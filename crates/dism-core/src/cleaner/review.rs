use super::custom_procs::driver_target_label;
use super::{
    cleanup_report, old_enough, plan_cleanup, CleanupAction, CleanupExecutionReport, CleanupPath,
    CleanupRule, FileStatus, PlannedCleanup, PlannedTarget, RuleCleanOutcome, SystemInfo,
    TargetKey,
};
use crate::drivers::compute_drivers_uncached;
use crate::file_stamp::{delete_open_target, open_for_verification, single_link, TargetStamp};
use crate::win_util::{has_reparse_point_in_ancestors, is_local_drive_path, pin_directory};
use std::cmp::Reverse;
use std::collections::HashMap;
use std::fs::File;
use std::hash::{BuildHasher, RandomState};
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    ERROR_DIR_NOT_EMPTY, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_READ_DATA, FILE_SHARE_DELETE, FILE_SHARE_READ,
};
use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

use super::versions::VersionGuard;

pub const CLEANUP_REVIEW_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub struct CleanupReviews {
    ids: RandomState,
    sequence: u64,
    pending: Option<(String, Instant, ReviewedCleanup)>,
}

impl CleanupReviews {
    pub fn store(&mut self, plan: ReviewedCleanup, now: Instant) -> String {
        self.sequence = self.sequence.wrapping_add(1);
        let id = format!("{:016x}", self.ids.hash_one(self.sequence));
        self.pending = Some((id.clone(), now, plan));
        id
    }

    pub fn take(&mut self, id: &str, now: Instant) -> Option<ReviewedCleanup> {
        let (expected, created, _) = self.pending.as_ref()?;
        if now.saturating_duration_since(*created) >= CLEANUP_REVIEW_TTL {
            self.clear();
            return None;
        }
        if id != expected {
            return None;
        }
        self.pending.take().map(|(_, _, plan)| plan)
    }

    pub fn clear(&mut self) {
        self.pending = None;
    }
}

#[derive(Debug)]
pub struct CleanupReviewUnavailable;

impl std::fmt::Display for CleanupReviewUnavailable {
    fn fmt(&self, output: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        output.write_str("Cleanup review is no longer available. Review the selected rules again.")
    }
}

impl std::error::Error for CleanupReviewUnavailable {}

/// Desktop cleanup plan. Execution consumes the plan and only considers its captured targets.
pub struct ReviewedCleanup {
    history: crate::cleanup_history::Estimate,
    outcomes: Vec<RuleCleanOutcome>,
    files: Vec<(PlannedTarget, TargetStamp)>,
    directories: Vec<(usize, CleanupPath, TargetStamp)>,
    assoc_changed: bool,
}

fn acquire_version_lock(
    path: &CleanupPath,
    locks: &mut HashMap<usize, (Arc<VersionGuard>, Option<File>)>,
) -> bool {
    let Some(guard) = path.version_guard.as_ref() else {
        return true;
    };
    let key = Arc::as_ptr(guard) as usize;
    locks
        .entry(key)
        .or_insert_with(|| (Arc::clone(guard), guard.lock()))
        .1
        .is_some()
}

impl ReviewedCleanup {
    pub fn prepare(
        rules: &[CleanupRule],
        rule_ids: &[String],
        sys: &SystemInfo,
    ) -> (Self, CleanupExecutionReport) {
        let wanted = rule_ids.iter().map(String::as_str).collect();
        let PlannedCleanup {
            mut outcomes,
            targets,
            directories,
            assoc_changed,
        } = plan_cleanup(rules, &wanted, sys, true);
        let mut files = Vec::new();
        let mut reviewed_dirs = Vec::new();

        for mut target in targets {
            let outcome = &mut outcomes[target.owner];
            if target.status != FileStatus::Ready {
                outcome.record_target(&target, Ok((target.status, 0)));
                continue;
            }
            let is_driver = matches!(target.action, CleanupAction::RemoveDriver(_));
            let access = if is_driver { 0 } else { DELETE };
            match capture_stamp(&target.target, false, access, &outcome.id) {
                Ok(stamp) => {
                    if !is_driver {
                        target.size = stamp.file_size().unwrap();
                    }
                    files.push((target, stamp));
                }
                Err(error) => record_check_error(outcome, &target.target.path, error),
            }
        }
        for (owner, directory) in directories {
            match capture_stamp(&directory, true, DELETE, &outcomes[owner].id) {
                Ok(stamp) => reviewed_dirs.push((owner, directory, stamp)),
                Err(error) => record_check_error(&mut outcomes[owner], &directory.path, error),
            }
        }

        let mut preview = outcomes.clone();
        for (target, _) in &files {
            preview[target.owner].record_target(target, Ok((FileStatus::Ready, target.size)));
        }
        for (owner, _, _) in &reviewed_dirs {
            preview[*owner].review.get_or_insert_default().directories += 1;
        }
        let plan = Self {
            history: crate::cleanup_history::Estimate::capture(rules, &preview),
            outcomes,
            files,
            directories: reviewed_dirs,
            assoc_changed,
        };
        (plan, cleanup_report(preview, true))
    }

    pub fn confirm(self, lease: &super::CleanupLease) -> CleanupExecutionReport {
        if let Err(e) = self.validate_consent(false) {
            return self.blocked(e);
        }
        self.run_confirmed(lease).0
    }

    pub fn requires_archive_ack(&self) -> bool {
        self.outcomes
            .iter()
            .any(|row| row.id == crate::catalog::ARCHIVE_RULE_ID)
    }

    fn validate_consent(&self, acknowledge_archive_loss: bool) -> anyhow::Result<()> {
        anyhow::ensure!(
            !self.requires_archive_ack() || (self.outcomes.len() == 1 && acknowledge_archive_loss),
            "会话归档须单独核对并明确确认永久删除。 / Review archives separately and explicitly acknowledge permanent transcript loss."
        );
        Ok(())
    }

    pub fn confirm_with_system(
        self,
        lease: &super::CleanupLease,
        acknowledge_archive_loss: bool,
    ) -> anyhow::Result<(
        CleanupExecutionReport,
        crate::sysinfo::DiskStats,
        SystemInfo,
    )> {
        self.validate_consent(acknowledge_archive_loss)?;
        Ok(self.run_confirmed(lease))
    }

    /// Measure inside the lease, after any native prompt. The immediate
    /// report and the saved entry must share the exact same disk samples.
    fn run_confirmed(
        mut self,
        _lease: &super::CleanupLease,
    ) -> (
        CleanupExecutionReport,
        crate::sysinfo::DiskStats,
        SystemInfo,
    ) {
        let estimate = std::mem::take(&mut self.history);
        let before = SystemInfo::collect().system_disk;
        let mut report = self.execute();
        let after = SystemInfo::collect();
        report.history_saved = estimate.save(&report, &before, &after);
        (report, before, after)
    }

    pub(super) fn blocked(mut self, error: anyhow::Error) -> CleanupExecutionReport {
        for outcome in &mut self.outcomes {
            outcome.record_error("Cleanup", &error);
        }
        cleanup_report(self.outcomes, false)
    }

    pub(super) fn execute(mut self) -> CleanupExecutionReport {
        // Recheck eligibility for dynamic system rules; new matches are never added to the plan.
        let driver_targets: HashMap<_, _> = if self
            .files
            .iter()
            .any(|(target, _)| matches!(target.action, CleanupAction::RemoveDriver(_)))
        {
            compute_drivers_uncached()
                .into_iter()
                .filter(|driver| driver.is_outdated_duplicate)
                .map(|driver| {
                    (
                        driver.published_name.to_ascii_lowercase(),
                        driver_target_label(&driver),
                    )
                })
                .collect()
        } else {
            HashMap::new()
        };

        let mut version_locks: HashMap<usize, (Arc<VersionGuard>, Option<File>)> = HashMap::new();
        for (target, stamp) in self.files {
            if !acquire_version_lock(&target.target, &mut version_locks) {
                self.outcomes[target.owner]
                    .review
                    .get_or_insert_default()
                    .skipped_changed += 1;
                continue;
            }
            let outcome = &mut self.outcomes[target.owner];
            let path = &target.target.path;
            let (access, sharing) = match &target.action {
                CleanupAction::Delete => (DELETE, 0),
                // PnPUtil acts on the driver package outside our handle.
                _ => (FILE_READ_DATA, FILE_SHARE_READ | FILE_SHARE_DELETE),
            };
            let Some(file) = verify_target(outcome, path, &stamp, false, access, sharing) else {
                continue;
            };
            if target.target.require_single_link && !single_link(&file) {
                outcome.review.get_or_insert_default().skipped_changed += 1;
                continue;
            }
            if target.target.modified_before.is_some() {
                match file.metadata() {
                    Ok(meta) if old_enough(&meta, target.target.modified_before) => (),
                    Ok(_) => {
                        outcome.review.get_or_insert_default().skipped_changed += 1;
                        continue;
                    }
                    Err(error) => {
                        record_check_error(outcome, path, error);
                        continue;
                    }
                }
            }
            match &target.action {
                CleanupAction::Delete => {
                    let result = delete_open_target(&file, false).map_err(Into::into);
                    drop(file);
                    outcome
                        .record_target(&target, result.map(|()| (FileStatus::Ready, target.size)));
                }
                CleanupAction::RemoveDriver(name)
                    if driver_targets.get(name) == Some(&target.path) =>
                {
                    drop(file);
                    let result = crate::drivers::delete_driver(name).map(|_| ());
                    outcome
                        .record_target(&target, result.map(|()| (FileStatus::Ready, target.size)));
                }
                _ => {
                    drop(file);
                    outcome.review.get_or_insert_default().skipped_changed += 1;
                }
            }
        }

        self.directories
            .sort_by_key(|(_, dir, _)| Reverse(dir.path.components().count()));
        for (owner, directory, stamp) in self.directories {
            let outcome = &mut self.outcomes[owner];
            if !acquire_version_lock(&directory, &mut version_locks) {
                outcome.review.get_or_insert_default().skipped_changed += 1;
                continue;
            }
            let path = &directory.path;
            let Some(dir) = verify_target(outcome, path, &stamp, true, DELETE, 0) else {
                continue;
            };
            match delete_open_target(&dir, true) {
                Ok(()) => outcome.review.get_or_insert_default().directories += 1,
                // Directory rules only remove empty directories.
                Err(error) if error.raw_os_error() == Some(ERROR_DIR_NOT_EMPTY as i32) => (),
                Err(error) => record_check_error(outcome, path, error),
            }
        }

        drop(version_locks);
        let report = cleanup_report(self.outcomes, false);
        if self.assoc_changed && report.total_deleted_files > 0 {
            unsafe {
                SHChangeNotify(
                    SHCNE_ASSOCCHANGED as i32,
                    SHCNF_IDLIST,
                    std::ptr::null(),
                    std::ptr::null(),
                );
            }
        }
        report
    }
}

fn ensure_allowed_path(path: &Path, rule_id: &str) -> io::Result<()> {
    // Resolve aliases (including DOS short names) before granting any action.
    let key = TargetKey::file(&path.canonicalize()?);
    if key.in_read_only_store() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Windows Installer and .NET assembly stores are read-only",
        ));
    }
    if !super::session_data::allows(&key, rule_id == crate::catalog::ARCHIVE_RULE_ID) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Protected session or backup data",
        ));
    }
    Ok(())
}

fn capture_stamp(
    target: &CleanupPath,
    directory: bool,
    access: u32,
    rule_id: &str,
) -> io::Result<TargetStamp> {
    let path = &target.path;
    if !is_local_drive_path(path) || has_reparse_point_in_ancestors(path, false) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Unsafe cleanup target path",
        ));
    }
    ensure_allowed_path(path, rule_id)?;
    let installer_stamp = match &target.version_guard {
        Some(guard) => guard.verified_installer(path)?,
        None => None,
    };
    let file = open_for_verification(path, directory, access, 0)?;
    if target.modified_before.is_some() && !old_enough(&file.metadata()?, target.modified_before) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Target is now too recent",
        ));
    }
    if target.require_single_link && !single_link(&file) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Shared cache file",
        ));
    }
    let stamp = TargetStamp::read(&file, directory)?;
    if installer_stamp.is_some_and(|expected| expected != stamp) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Installer changed during review",
        ));
    }
    Ok(stamp)
}

fn verify_target(
    outcome: &mut RuleCleanOutcome,
    path: &Path,
    expected: &TargetStamp,
    directory: bool,
    access: u32,
    sharing: u32,
) -> Option<File> {
    let result = (|| {
        let parent = path
            .parent()
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidData))?;
        let _parents = pin_directory(parent, false)?;
        ensure_allowed_path(path, &outcome.id)?;
        let file = open_for_verification(path, directory, access, sharing)?;
        let actual = TargetStamp::read(&file, directory)?;
        Ok((file, &actual == expected))
    })();
    match result {
        Ok((file, true)) => Some(file),
        Ok((_, false)) => {
            outcome.review.get_or_insert_default().skipped_changed += 1;
            None
        }
        Err(error) => {
            record_check_error(outcome, path, error);
            None
        }
    }
}

fn record_check_error(outcome: &mut RuleCleanOutcome, path: &Path, error: io::Error) {
    match error.kind() {
        io::ErrorKind::NotFound => outcome.review.get_or_insert_default().skipped_missing += 1,
        io::ErrorKind::InvalidData => outcome.review.get_or_insert_default().skipped_changed += 1,
        io::ErrorKind::PermissionDenied => outcome.skipped_protected_files += 1,
        _ if matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
        ) =>
        {
            outcome.skipped_locked_files += 1;
        }
        _ => outcome.record_error(path.display(), error),
    }
}
