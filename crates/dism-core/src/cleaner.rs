use crate::catalog::{Action, CleanupRule, CleanupScan, LocalizedText};
use crate::evaluator::{
    eval_condition, expand_expression, resolve_wildcard_roots_checked,
    resolve_wildcard_roots_until, wildcard_match_ci,
};
use crate::file_stamp::{open_for_verification, single_link};
use crate::scan_progress::{ScanPhase, ScanProgress};
use crate::sysinfo::SystemInfo;
use crate::win_util::{
    has_reparse_point_in_ancestors, normalize_win_path, FILE_ATTRIBUTE_REPARSE_POINT,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{hash_map::Entry, BTreeMap, HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use walkdir::WalkDir;
use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

const MAX_PREVIEW_FILES: usize = 100;

pub(crate) fn is_driver_package(name: &str) -> bool {
    package_versions::driver_package(name).is_some()
}

mod custom_procs;
pub(crate) mod developer;
mod inventory;
mod lease;
mod package_versions;
mod powertoys;
mod review;
mod session_data;
mod versions;
use custom_procs::handle_custom_proc;
pub use custom_procs::{is_deferred_system_task_proc, scan_custom_proc_name};
pub use inventory::{scan_application_inventory, ApplicationInventory};
pub use lease::{CleanupBusy, CleanupLease};
pub use review::{CleanupReviewUnavailable, CleanupReviews, ReviewedCleanup, CLEANUP_REVIEW_TTL};
use versions::VersionGuard;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum FileStatus {
    Ready,
    Locked,
    Protected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewFile {
    pub path: String,
    pub size_bytes: u64,
    pub status: FileStatus,
    pub reason: Option<String>,
    #[serde(default)]
    pub locking_processes: Vec<crate::lockcheck::LockingProcessInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupScanResult {
    pub id: String,
    pub name: LocalizedText,
    pub group: LocalizedText,
    pub description: LocalizedText,
    pub warning: Option<LocalizedText>,
    pub level: u8,
    pub source: String,
    pub applicable: bool,
    pub is_system_task: bool,
    pub system_task_proc: Option<String>,
    pub system_task_hint: Option<LocalizedText>,
    /// Logical size matching this rule before its age cutoff. A partial
    /// observation is unknown and must not be used as a growth baseline.
    #[serde(default)]
    pub matched_bytes: Option<u64>,
    pub cleanable_bytes: u64,
    pub cleanable_count: usize,
    pub skipped_locked_bytes: u64,
    pub skipped_locked_count: usize,
    pub skipped_protected_bytes: u64,
    pub skipped_protected_count: usize,
    pub preview_files: Vec<PreviewFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleCleanOutcome {
    pub id: String,
    pub name: LocalizedText,
    #[serde(default)]
    pub description: Option<LocalizedText>,
    #[serde(default)]
    pub warning: Option<LocalizedText>,
    #[serde(default)]
    pub level: Option<u8>,
    pub dry_run: bool,
    // Keep the aggregate fields for existing CLI, HTTP and MCP clients.
    pub deleted_bytes: u64,
    pub deleted_files: usize,
    #[serde(default)]
    pub actions: CleanupActionTotals,
    pub skipped_locked_files: usize,
    pub skipped_protected_files: usize,
    pub failed_files: usize,
    pub errors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<CleanupReviewCounts>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CleanupReviewCounts {
    pub directories: usize,
    pub skipped_changed: usize,
    pub skipped_missing: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CleanupActionTotals {
    pub permanent_delete: CleanupTargetTotals,
    pub recycle: CleanupTargetTotals,
    pub remove_driver: CleanupTargetTotals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupExecutionReport {
    /// Absent for simulations, empty plans or disabled recording.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_saved: Option<bool>,
    pub dry_run: bool,
    pub total_deleted_bytes: u64,
    pub total_deleted_files: usize,
    pub total_skipped_files: usize,
    pub outcomes: Vec<RuleCleanOutcome>,
}

#[derive(Debug, Default, Serialize)]
pub struct CleanupScanSummary {
    pub cleanable_bytes: u64,
    pub skipped_locked_bytes: u64,
    pub skipped_protected_bytes: u64,
    pub overlaps: Vec<CleanupOverlap>,
}

#[derive(Debug, Serialize)]
pub struct CleanupOverlap {
    pub rule_ids: Vec<String>,
    pub cleanable_bytes: u64,
}

#[derive(Debug, Default)]
pub struct CleanupBatchScan {
    pub items: Vec<CleanupScanResult>,
    pub summary: CleanupScanSummary,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum TargetKey {
    File(String),
    Driver(String),
}

impl TargetKey {
    fn file(path: &Path) -> Self {
        Self::File(normalize_win_path(path).to_string_lossy().into_owned())
    }

    fn in_read_only_store(&self) -> bool {
        matches!(self, Self::File(path) if crate::win_util::in_read_only_system_store(Path::new(path)))
    }
}

struct IndexedTarget {
    size: u64,
    diagnosis: TargetDiagnosis,
    probed: bool,
    first_rule: usize,
    other_rules: Vec<usize>,
}

type FileDiagnosis = (FileStatus, Option<String>);

enum TargetDiagnosis {
    Pending(Arc<OnceLock<Option<FileDiagnosis>>>),
    Ready(FileDiagnosis),
}

const INDEX_SHARDS: usize = 32;

#[derive(Default)]
struct ScanIndex<'a> {
    hasher: RandomState,
    targets: [Mutex<HashMap<TargetKey, IndexedTarget>>; INDEX_SHARDS],
    progress: Option<&'a ScanProgress>,
}

impl ScanIndex<'_> {
    fn observe(
        &self,
        key: &TargetKey,
        rule: usize,
        size: u64,
        io_probe: bool,
        diagnose: impl FnOnce() -> (FileStatus, Option<String>),
    ) -> Option<(u64, FileStatus, Option<String>)> {
        let shard = self.hasher.hash_one(key) as usize % INDEX_SHARDS;
        if self.progress.is_some_and(ScanProgress::is_cancelled) {
            return None;
        }
        // Progress counts unique targets. A later rule may upgrade a fast
        // diagnosis to an I/O probe without discovering another file.
        let count_target = || {
            if let Some(progress) = self.progress {
                progress.file_processed();
            }
        };
        let (size, probe, owns_probe) = {
            let mut targets = self.targets[shard]
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match targets.entry(key.clone()) {
                Entry::Vacant(entry) if !io_probe => {
                    let (status, reason) = diagnose();
                    entry.insert(IndexedTarget {
                        size,
                        diagnosis: TargetDiagnosis::Ready((status, reason.clone())),
                        probed: false,
                        first_rule: rule,
                        other_rules: Vec::new(),
                    });
                    count_target();
                    return Some((size, status, reason));
                }
                Entry::Vacant(entry) => {
                    let probe = Arc::new(OnceLock::new());
                    entry.insert(IndexedTarget {
                        size,
                        diagnosis: TargetDiagnosis::Pending(Arc::clone(&probe)),
                        probed: true,
                        first_rule: rule,
                        other_rules: Vec::new(),
                    });
                    count_target();
                    (size, probe, true)
                }
                Entry::Occupied(mut entry) => {
                    let target = entry.get_mut();
                    if target.first_rule == rule || target.other_rules.contains(&rule) {
                        return None;
                    }
                    target.other_rules.push(rule);
                    if !target.probed
                        && io_probe
                        && matches!(target.diagnosis, TargetDiagnosis::Ready(_))
                    {
                        let probe = Arc::new(OnceLock::new());
                        target.probed = true;
                        target.diagnosis = TargetDiagnosis::Pending(Arc::clone(&probe));
                        (target.size, probe, true)
                    } else {
                        match &target.diagnosis {
                            TargetDiagnosis::Ready((status, reason)) => {
                                return Some((target.size, *status, reason.clone()));
                            }
                            TargetDiagnosis::Pending(probe) => {
                                (target.size, Arc::clone(probe), false)
                            }
                        }
                    }
                }
            }
        };
        // Multiple rules can wait for one target, while other paths in the shard keep scanning.
        if owns_probe {
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(diagnose)) {
                Ok(result) => {
                    let _ = probe.set(Some(result));
                }
                Err(panic) => {
                    // Unblock rules waiting for this path before unwinding the scan.
                    let _ = probe.set(None);
                    std::panic::resume_unwind(panic);
                }
            }
        }
        let (status, reason) = probe.wait().as_ref()?;
        let mut targets = self.targets[shard]
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let target = targets
            .get_mut(key)
            .expect("indexed target is retained until summary");
        if matches!(target.diagnosis, TargetDiagnosis::Pending(_)) {
            target.diagnosis = TargetDiagnosis::Ready((*status, reason.clone()));
        }
        Some((size, *status, reason.clone()))
    }

    fn summarize(self, rules: &[CleanupRule]) -> anyhow::Result<CleanupScanSummary> {
        let mut summary = CleanupScanSummary::default();
        let mut overlaps = BTreeMap::<Vec<usize>, u64>::new();
        for shard in self.targets {
            for mut target in shard
                .into_inner()
                .unwrap_or_else(|e| e.into_inner())
                .into_values()
            {
                if let Some(progress) = self.progress {
                    progress.check()?;
                }
                let TargetDiagnosis::Ready((status, _)) = target.diagnosis else {
                    unreachable!("all diagnoses finish before summarizing the scan");
                };
                match status {
                    FileStatus::Ready => {
                        summary.cleanable_bytes += target.size;
                        if !target.other_rules.is_empty() && target.size != 0 {
                            target.other_rules.push(target.first_rule);
                            target.other_rules.sort_unstable();
                            *overlaps.entry(target.other_rules).or_default() += target.size;
                        }
                    }
                    FileStatus::Locked => summary.skipped_locked_bytes += target.size,
                    FileStatus::Protected => summary.skipped_protected_bytes += target.size,
                }
            }
        }
        summary.overlaps = overlaps
            .into_iter()
            .map(|(indices, cleanable_bytes)| CleanupOverlap {
                rule_ids: indices
                    .into_iter()
                    .map(|index| rules[index].id.clone())
                    .collect(),
                cleanable_bytes,
            })
            .collect();
        Ok(summary)
    }
}

struct CollectedTargets<'a> {
    files: CollectedFiles<'a>,
    removable_dirs: Vec<CleanupPath>,
    is_system_task: bool,
    system_task_proc: Option<String>,
    system_task_hint: Option<LocalizedText>,
    assoc_changed: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CleanupTargetTotals {
    pub bytes: u64,
    pub count: usize,
}

#[derive(Default)]
struct CollectedFiles<'a> {
    preview_only: bool,
    custom_rule: bool,
    archive_rule: bool,
    require_single_link: bool,
    index: Option<(&'a ScanIndex<'a>, usize)>,
    targets: Vec<(TargetKey, CleanupPath, PreviewFile)>,
    version_guard: Option<Arc<VersionGuard>>,
    modified_before: Option<SystemTime>,
    directory_markers: Vec<String>,
    items: Vec<PreviewFile>,
    ready: CleanupTargetTotals,
    locked: CleanupTargetTotals,
    protected: CleanupTargetTotals,
    incomplete: bool,
    deferred: HashMap<TargetKey, u64>,
}

impl CollectedFiles<'_> {
    fn matching_roots(&mut self, pattern: &str, drives: &[String]) -> Vec<PathBuf> {
        let mut partial = false;
        let roots =
            resolve_wildcard_roots_checked(pattern, drives, &|| self.cancelled(), &mut partial);
        self.incomplete |= partial;
        roots
    }

    fn matched_bytes(&self) -> Option<u64> {
        if self.incomplete
            || self.cancelled()
            || self.locked.count != 0
            || self.protected.count != 0
        {
            return None;
        }
        self.deferred
            .values()
            .try_fold(self.ready.bytes, |sum, &size| sum.checked_add(size))
    }

    fn cancelled(&self) -> bool {
        self.index
            .and_then(|(index, _)| index.progress)
            .is_some_and(ScanProgress::is_cancelled)
    }

    fn observe(
        &self,
        key: &TargetKey,
        seen_paths: &mut HashSet<TargetKey>,
        size: u64,
        io_probe: bool,
        diagnose: impl FnOnce() -> (FileStatus, Option<String>),
    ) -> Option<(u64, FileStatus, Option<String>)> {
        if let Some((index, rule)) = self.index {
            return index.observe(key, rule, size, io_probe, diagnose);
        }
        if !seen_paths.insert(key.clone()) {
            return None;
        }
        let (status, reason) = diagnose();
        Some((size, status, reason))
    }

    fn record(&mut self, key: TargetKey, path: &Path, file: PreviewFile) {
        if self.preview_only {
            self.push_preview(file);
        } else {
            self.targets.push((key, self.cleanup_path(path), file));
        }
    }

    fn cleanup_path(&self, path: &Path) -> CleanupPath {
        CleanupPath {
            path: path.to_path_buf(),
            require_single_link: self.require_single_link,
            version_guard: self.version_guard.clone(),
            modified_before: self.modified_before,
        }
    }

    fn push_preview(&mut self, file: PreviewFile) {
        let totals = match file.status {
            FileStatus::Ready => &mut self.ready,
            FileStatus::Locked => &mut self.locked,
            FileStatus::Protected => &mut self.protected,
        };
        totals.bytes += file.size_bytes;
        totals.count += 1;
        self.items.push(file);
        if self.items.len() == MAX_PREVIEW_FILES * 2 {
            self.trim_preview();
        }
    }

    fn trim_preview(&mut self) {
        self.items.sort_by_key(|file| Reverse(file.size_bytes));
        self.items.truncate(MAX_PREVIEW_FILES);
    }
}

/// Scans all applicable cleanup rules in parallel without modifying any files.
pub fn scan_all(rules: &[CleanupRule], sys: &SystemInfo) -> Vec<CleanupScanResult> {
    rules
        .par_iter()
        .map(|rule| scan_rule(rule, sys))
        .filter(|res| res.applicable)
        .collect()
}

pub fn scan_all_with_summary(rules: &[CleanupRule], sys: &SystemInfo) -> CleanupBatchScan {
    scan_all_with_summary_inner(rules, sys, None)
        .expect("Untracked cleanup scans cannot be cancelled")
}

pub fn scan_all_with_progress(
    rules: &[CleanupRule],
    sys: &SystemInfo,
    progress: &ScanProgress,
) -> anyhow::Result<CleanupBatchScan> {
    scan_all_with_summary_inner(rules, sys, Some(progress))
}

fn scan_all_with_summary_inner(
    rules: &[CleanupRule],
    sys: &SystemInfo,
    progress: Option<&ScanProgress>,
) -> anyhow::Result<CleanupBatchScan> {
    let index = ScanIndex {
        progress,
        ..ScanIndex::default()
    };
    let items = rules
        .par_iter()
        .enumerate()
        .map(|(rule_index, rule)| {
            if let Some(progress) = progress {
                progress.check()?;
            }
            Ok(scan_rule_with_budget(
                rule,
                sys,
                64,
                Some((&index, rule_index)),
            ))
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    if let Some(progress) = progress {
        progress.check()?;
        progress.set_phase(ScanPhase::Finishing, None);
    }
    let summary = index.summarize(rules)?;
    Ok(CleanupBatchScan {
        items: items
            .into_iter()
            .filter(|result| result.applicable)
            .collect(),
        summary,
    })
}

/// Scans a single rule using fast budgeted handle probing (ideal for bulk `scan_all`).
pub fn scan_rule(rule: &CleanupRule, sys: &SystemInfo) -> CleanupScanResult {
    scan_rule_with_budget(rule, sys, 64, None)
}

/// Scans one rule with full handle diagnostics and checks up to six locked preview files.
pub fn scan_rule_preview(rule: &CleanupRule, sys: &SystemInfo) -> CleanupScanResult {
    let mut res = scan_rule_with_budget(rule, sys, usize::MAX, None);
    for file in res
        .preview_files
        .iter_mut()
        .filter(|file| file.status == FileStatus::Locked)
        .take(6)
    {
        let processes = crate::lockcheck::find_locking_processes(Path::new(&file.path));
        if !processes.is_empty() {
            let summary: Vec<_> = processes
                .iter()
                .take(3)
                .map(|p| format!("{} (PID {})", p.app_name, p.pid))
                .collect();
            file.reason = Some(format!("被进程占用: {}", summary.join(", ")));
            file.locking_processes = processes;
        }
    }
    res
}

fn scan_rule_with_budget(
    rule: &CleanupRule,
    sys: &SystemInfo,
    probe_budget: usize,
    index: Option<(&ScanIndex<'_>, usize)>,
) -> CleanupScanResult {
    let Some(active_scan) = select_active_scan(rule, sys) else {
        return empty_result(rule, false);
    };

    let name = active_scan
        .name_override
        .clone()
        .unwrap_or_else(|| rule.name.clone());
    let description = active_scan
        .description_override
        .clone()
        .unwrap_or_else(|| rule.description.clone());
    let warning = active_scan
        .warning_override
        .clone()
        .or_else(|| rule.warning.clone());

    // A running browser can keep many small cache entries open. Match the
    // review probe for all of them, including entries after the first page.
    let probe_budget = if rule.source == "app-cache" {
        usize::MAX
    } else {
        probe_budget
    };
    let mut collected = collect_scan_targets(active_scan, sys, probe_budget, true, rule, index);
    collected.files.trim_preview();

    CleanupScanResult {
        id: rule.id.clone(),
        name,
        group: rule.group.clone(),
        description,
        warning,
        level: rule.level,
        source: rule.source.clone(),
        applicable: true,
        is_system_task: collected.is_system_task,
        system_task_proc: collected.system_task_proc,
        system_task_hint: collected.system_task_hint,
        matched_bytes: collected.files.matched_bytes(),
        cleanable_bytes: collected.files.ready.bytes,
        cleanable_count: collected.files.ready.count,
        skipped_locked_bytes: collected.files.locked.bytes,
        skipped_locked_count: collected.files.locked.count,
        skipped_protected_bytes: collected.files.protected.bytes,
        skipped_protected_count: collected.files.protected.count,
        preview_files: collected.files.items,
    }
}

/// Executes cleanup (or Dry-Run simulation when `dry_run == true`) for selected rule IDs.
pub fn execute_cleanup(
    rules: &[CleanupRule],
    rule_ids: &[String],
    sys: &SystemInfo,
    dry_run: bool,
) -> CleanupExecutionReport {
    if !dry_run {
        let (plan, _) = ReviewedCleanup::prepare(rules, rule_ids, sys);
        return match CleanupLease::try_acquire() {
            Ok(lease) => plan.confirm(&lease),
            Err(error) => plan.blocked(error),
        };
    }

    let wanted = rule_ids.iter().map(String::as_str).collect();
    let PlannedCleanup {
        mut outcomes,
        targets,
        ..
    } = plan_cleanup(rules, &wanted, sys, false);
    for target in targets {
        outcomes[target.owner].record_target(&target, Ok((target.status, target.size)));
    }
    cleanup_report(outcomes, true)
}

impl RuleCleanOutcome {
    fn record_target(&mut self, target: &PlannedTarget, result: anyhow::Result<(FileStatus, u64)>) {
        match result {
            Ok((FileStatus::Ready, bytes)) => {
                let totals = match target.action {
                    CleanupAction::Delete => &mut self.actions.permanent_delete,
                    CleanupAction::RemoveDriver(_) => &mut self.actions.remove_driver,
                };
                totals.count += 1;
                totals.bytes += bytes;
                self.deleted_files += 1;
                self.deleted_bytes += bytes;
            }
            Ok((FileStatus::Locked, _)) => self.skipped_locked_files += 1,
            Ok((FileStatus::Protected, _)) => self.skipped_protected_files += 1,
            Err(error) => self.record_error(&target.path, error),
        }
    }

    fn record_error(&mut self, path: impl std::fmt::Display, error: impl std::fmt::Display) {
        self.failed_files += 1;
        if self.errors.len() < 10 {
            self.errors.push(format!("{path}: {error}"));
        }
    }
}

fn cleanup_report(mut outcomes: Vec<RuleCleanOutcome>, dry_run: bool) -> CleanupExecutionReport {
    for outcome in &mut outcomes {
        outcome.dry_run = dry_run;
    }
    CleanupExecutionReport {
        history_saved: None,
        dry_run,
        total_deleted_bytes: outcomes.iter().map(|o| o.deleted_bytes).sum(),
        total_deleted_files: outcomes.iter().map(|o| o.deleted_files).sum(),
        total_skipped_files: outcomes
            .iter()
            .map(|o| {
                o.skipped_locked_files
                    + o.skipped_protected_files
                    + o.review
                        .as_ref()
                        .map_or(0, |r| r.skipped_changed + r.skipped_missing)
            })
            .sum(),
        outcomes,
    }
}

struct PlannedTarget {
    owner: usize,
    path: String,
    target: CleanupPath,
    size: u64,
    status: FileStatus,
    action: CleanupAction,
}

struct CleanupPath {
    path: PathBuf,
    require_single_link: bool,
    version_guard: Option<Arc<VersionGuard>>,
    modified_before: Option<SystemTime>,
}

impl CleanupPath {
    fn retain_filters(&mut self, other: Self) {
        self.require_single_link |= other.require_single_link;
        if self.version_guard.is_none() {
            self.version_guard = other.version_guard;
        }
        if let Some(cutoff) = other.modified_before {
            self.modified_before = Some(
                self.modified_before
                    .map_or(cutoff, |existing| existing.min(cutoff)),
            );
        }
    }
}

enum CleanupAction {
    Delete,
    RemoveDriver(String),
}

struct PlannedCleanup {
    outcomes: Vec<RuleCleanOutcome>,
    targets: Vec<PlannedTarget>,
    directories: Vec<(usize, CleanupPath)>,
    assoc_changed: bool,
}

fn plan_cleanup(
    rules: &[CleanupRule],
    wanted: &HashSet<&str>,
    sys: &SystemInfo,
    include_dirs: bool,
) -> PlannedCleanup {
    let mut outcomes = Vec::new();
    let mut targets: Vec<PlannedTarget> = Vec::new();
    let mut by_key = HashMap::<TargetKey, usize>::new();
    let mut dirs: Vec<(usize, CleanupPath)> = Vec::new();
    let mut by_dir = HashMap::<TargetKey, usize>::new();
    let mut assoc_changed = false;

    for rule in rules
        .iter()
        .filter(|rule| wanted.contains(rule.id.as_str()) && !is_read_only_inventory(rule))
    {
        let owner = outcomes.len();
        let active_scan = select_active_scan(rule, sys);
        outcomes.push(RuleCleanOutcome {
            id: rule.id.clone(),
            name: active_scan
                .and_then(|scan| scan.name_override.clone())
                .unwrap_or_else(|| rule.name.clone()),
            description: Some(
                active_scan
                    .and_then(|scan| scan.description_override.clone())
                    .unwrap_or_else(|| rule.description.clone()),
            ),
            warning: active_scan
                .and_then(|scan| scan.warning_override.clone())
                .or_else(|| rule.warning.clone()),
            level: Some(rule.level),
            dry_run: false,
            deleted_bytes: 0,
            deleted_files: 0,
            actions: CleanupActionTotals::default(),
            skipped_locked_files: 0,
            skipped_protected_files: 0,
            failed_files: 0,
            errors: Vec::new(),
            review: None,
        });
        let Some(active_scan) = active_scan else {
            continue;
        };
        let collected = collect_scan_targets(active_scan, sys, usize::MAX, false, rule, None);
        assoc_changed |= collected.assoc_changed;
        for (key, candidate, file) in collected.files.targets {
            if let Some(&index) = by_key.get(&key) {
                let target = &mut targets[index];
                target.status = target.status.max(file.status);
                target.target.retain_filters(candidate);
                continue;
            }
            let action = match &key {
                TargetKey::Driver(name) => CleanupAction::RemoveDriver(name.clone()),
                TargetKey::File(_) => CleanupAction::Delete,
            };
            by_key.insert(key, targets.len());
            targets.push(PlannedTarget {
                owner,
                path: file.path,
                target: candidate,
                size: file.size_bytes,
                status: file.status,
                action,
            });
        }
        if include_dirs {
            for dir in collected.removable_dirs {
                let key = TargetKey::file(&dir.path);
                if key.in_read_only_store() || !session_data::allows(&key, false) {
                    continue;
                }
                match by_dir.entry(key) {
                    Entry::Occupied(entry) => dirs[*entry.get()].1.retain_filters(dir),
                    Entry::Vacant(entry) => {
                        entry.insert(dirs.len());
                        dirs.push((owner, dir));
                    }
                }
            }
        }
    }
    PlannedCleanup {
        outcomes,
        targets,
        directories: dirs,
        assoc_changed,
    }
}

fn empty_result(rule: &CleanupRule, applicable: bool) -> CleanupScanResult {
    CleanupScanResult {
        id: rule.id.clone(),
        name: rule.name.clone(),
        group: rule.group.clone(),
        description: rule.description.clone(),
        warning: rule.warning.clone(),
        level: rule.level,
        source: rule.source.clone(),
        applicable,
        is_system_task: false,
        system_task_proc: None,
        system_task_hint: None,
        matched_bytes: None,
        cleanable_bytes: 0,
        cleanable_count: 0,
        skipped_locked_bytes: 0,
        skipped_locked_count: 0,
        skipped_protected_bytes: 0,
        skipped_protected_count: 0,
        preview_files: Vec::new(),
    }
}

const SQUIRREL_LOG_RULE: &str = "clean-080";

fn inventory_action(action: &Action) -> bool {
    matches!(action, Action::Custom { proc_name, .. }
        if matches!(proc_name.as_str(), "BuiltinInstallerCleanup" | "BuiltinInstallerBaseline" | "BuiltinAssemblyInventory"))
}

fn is_read_only_inventory(rule: &CleanupRule) -> bool {
    matches!(rule.id.as_str(), "clean-016" | "clean-026" | "clean-060")
        || rule
            .scans
            .iter()
            .any(|scan| scan.actions.iter().any(inventory_action))
}

fn select_active_scan<'a>(rule: &'a CleanupRule, sys: &SystemInfo) -> Option<&'a CleanupScan> {
    if !session_data::valid_rule(rule) {
        return None;
    }
    // Legacy catalogs can contain direct deletion actions for $PatchCache$ or .NET.
    // Never execute alternate or mixed file actions as an inventory rule.
    if is_read_only_inventory(rule)
        && (rule.scans.len() != 1
            || !matches!(rule.scans[0].actions.as_slice(), [action] if inventory_action(action)))
    {
        return None;
    }
    // An older external catalog could otherwise re-enable recursive removal of
    // pending updates. Enforce the same scope for scans, reviews and dry runs.
    if rule.id == SQUIRREL_LOG_RULE
        && (rule.level != 1
            || rule.scans.len() != 1
            || !matches!(
                rule.scans[0].actions.as_slice(),
                [Action::General { root_path, flags, queries, min_age_days: Some(7..), .. }]
                    if root_path == r"%LOCALAPPDATA%\SquirrelTemp"
                        && flags == "File"
                        && queries.as_slice() == ["SquirrelSetup.log"]
            ))
    {
        return None;
    }
    rule.scans
        .iter()
        .find(|scan| eval_condition(&scan.applicable, sys))
}

fn collect_scan_targets<'a>(
    scan: &CleanupScan,
    sys: &SystemInfo,
    mut probe_budget: usize,
    preview_only: bool,
    rule: &CleanupRule,
    index: Option<(&'a ScanIndex<'a>, usize)>,
) -> CollectedTargets<'a> {
    let mut files = CollectedFiles {
        preview_only,
        custom_rule: rule.source == "custom",
        archive_rule: rule.id == crate::catalog::ARCHIVE_RULE_ID,
        require_single_link: rule.source == "app-cache"
            || rule.id == SQUIRREL_LOG_RULE
            || session_data::is_sensitive(rule),
        index,
        ..CollectedFiles::default()
    };
    let mut seen_paths = HashSet::<TargetKey>::new();
    let mut removable_dirs = Vec::new();
    let mut is_system_task = false;
    let mut system_task_proc = scan_custom_proc_name(scan);
    let mut system_task_hint: Option<LocalizedText> = None;
    let mut assoc_changed = false;
    let scan_time = SystemTime::now();

    for action in &scan.actions {
        if files.cancelled() {
            break;
        }
        match action {
            Action::PowerToysDownload => {
                let Some(cutoff) = scan_time.checked_sub(powertoys::MIN_AGE) else {
                    continue;
                };
                files.modified_before = Some(cutoff);
                files.require_single_link = true;
                powertoys::collect(sys, &mut files, &mut seen_paths, &mut probe_budget);
                files.version_guard = None;
                files.require_single_link = false;
                files.modified_before = None;
            }
            Action::DeveloperCache { tool } => {
                let Some(cutoff) = scan_time.checked_sub(Duration::from_secs(7 * 86_400)) else {
                    files.incomplete = true;
                    continue;
                };
                files.modified_before = Some(cutoff);
                files.require_single_link = true;
                developer::collect(*tool, sys, &mut files, &mut seen_paths, &mut probe_budget);
                files.require_single_link = false;
                files.modified_before = None;
            }
            Action::General {
                root_path,
                flags,
                id,
                queries,
                excluded,
                min_age_days,
                directory_markers,
            } => {
                if let Some(cond_id) = id {
                    if let Some(cond) = scan.named_applicables.get(cond_id) {
                        if !eval_condition(cond, sys) {
                            continue;
                        }
                    }
                }
                files.modified_before = match min_age_days {
                    Some(days) => {
                        let Some(cutoff) =
                            scan_time.checked_sub(Duration::from_secs(u64::from(*days) * 86_400))
                        else {
                            files.incomplete = true;
                            continue;
                        };
                        Some(cutoff)
                    }
                    None => None,
                };
                files.directory_markers.clone_from(directory_markers);
                collect_general_action(
                    root_path,
                    flags,
                    queries,
                    excluded,
                    sys,
                    &mut files,
                    &mut seen_paths,
                    &mut removable_dirs,
                    &mut probe_budget,
                );
                files.modified_before = None;
                files.directory_markers.clear();
            }
            Action::VersionedDirectory {
                root_path,
                version_file,
            } => {
                versions::collect_versioned_directories(
                    root_path,
                    version_file,
                    sys,
                    &mut files,
                    &mut seen_paths,
                    &mut removable_dirs,
                    &mut probe_budget,
                );
            }
            Action::Custom { proc_name, .. } => {
                handle_custom_proc(
                    proc_name,
                    sys,
                    &mut files,
                    &mut seen_paths,
                    &mut removable_dirs,
                    &mut is_system_task,
                    &mut system_task_proc,
                    &mut system_task_hint,
                    &mut probe_budget,
                );
            }
            Action::ExplorerNotify { notify_type, .. }
                if notify_type.eq_ignore_ascii_case("AssocChanged") =>
            {
                assoc_changed = true;
            }
            _ => {}
        }
    }

    CollectedTargets {
        files,
        removable_dirs,
        is_system_task,
        system_task_proc,
        system_task_hint,
        assoc_changed,
    }
}

fn is_hkcu_dynamic_root(root_path: &str) -> bool {
    let lower = root_path.to_ascii_lowercase();
    lower.contains("hkey_current_user") || lower.contains("hkcu")
}

#[allow(clippy::too_many_arguments)]
fn collect_general_action(
    root_path: &str,
    flags: &str,
    queries: &[String],
    excluded: &[String],
    sys: &SystemInfo,
    files: &mut CollectedFiles<'_>,
    seen_paths: &mut HashSet<TargetKey>,
    removable_dirs: &mut Vec<CleanupPath>,
    probe_budget: &mut usize,
) {
    let Some(expanded_root) = expand_expression(root_path, None) else {
        files.incomplete = true;
        return;
    };

    // These rules name literal directories. Never expand a profile
    // variable containing a wildcard into a different user's cache.
    if files.require_single_link
        && (expanded_root.contains(['*', '?'])
            || !crate::win_util::is_local_drive_path(Path::new(&expanded_root))
            || Path::new(&expanded_root)
                .components()
                .any(|part| part == Component::ParentDir))
    {
        files.incomplete = true;
        return;
    }
    let protected_check = files.custom_rule || is_hkcu_dynamic_root(root_path);
    let allow_dirs = files.modified_before.is_none() && flags_allows_dirs(flags);

    // Handle trailing wildcard file pattern directly in RootPath when queries is empty (e.g. `...\CLR_*\*.log`)
    let (effective_root, effective_queries): (String, Vec<String>) =
        if queries.is_empty() && has_leaf_wildcard(&expanded_root) {
            let norm = expanded_root.replace('/', "\\");
            if let Some(pos) = norm.rfind('\\') {
                (norm[..pos].to_string(), vec![norm[pos + 1..].to_string()])
            } else {
                (expanded_root, Vec::new())
            }
        } else {
            (expanded_root, queries.to_vec())
        };

    let roots = files.matching_roots(&effective_root, &sys.fixed_drives);
    for root_dir in roots {
        if files.cancelled() {
            return;
        }
        if has_reparse_point_in_ancestors(&root_dir, true) {
            files.incomplete = true;
            continue;
        }
        let Ok(root_meta) = std::fs::symlink_metadata(&root_dir) else {
            files.incomplete = true;
            continue;
        };
        if root_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (files.require_single_link && !root_meta.is_dir())
        {
            files.incomplete = true;
            continue;
        }
        let resolved = root_dir.canonicalize();
        files.incomplete |= resolved.is_err();
        if resolved
            .as_ref()
            .is_ok_and(|path| TargetKey::file(path).in_read_only_store())
        {
            continue;
        }
        let canonical_root = if protected_check {
            let Ok(canonical) = resolved else {
                continue;
            };
            if crate::diskmap::is_protected_recycle_target(&canonical) {
                continue;
            }
            Some(canonical)
        } else {
            None
        };
        let root_str = root_dir.to_string_lossy().into_owned();
        let Some(mut expanded_exclusions) = excluded
            .iter()
            .map(|ex| expand_expression(ex, Some(&root_str)))
            .collect::<Option<Vec<_>>>()
        else {
            files.incomplete = true;
            continue;
        };
        expanded_exclusions.retain(|path| !path.trim().is_empty());

        if effective_queries.is_empty() {
            if !has_directory_markers(&root_dir, &root_meta, &files.directory_markers) {
                continue;
            }
            if root_meta.is_file() {
                record_file_with_meta(
                    &root_dir,
                    Some(&root_meta),
                    files,
                    seen_paths,
                    sys.is_admin,
                    probe_budget,
                );
            } else {
                walk_dir_filtered(
                    &root_dir,
                    &root_dir,
                    &expanded_exclusions,
                    allow_dirs,
                    false,
                    sys.is_admin,
                    files,
                    seen_paths,
                    removable_dirs,
                    probe_budget,
                );
            }
        } else {
            for q in &effective_queries {
                let q_norm = q.replace('/', "\\");
                let pattern = format!(
                    "{}\\{}",
                    root_str.trim_end_matches('\\'),
                    q_norm.trim_start_matches('\\')
                );
                let matched_roots = files.matching_roots(&pattern, &sys.fixed_drives);
                for target in matched_roots {
                    if files.cancelled() {
                        return;
                    }
                    if is_excluded(&target, &root_dir, &expanded_exclusions) {
                        continue;
                    }
                    if has_reparse_point_in_ancestors(&target, true) {
                        files.incomplete = true;
                        continue;
                    }
                    let resolved = target.canonicalize();
                    files.incomplete |= resolved.is_err();
                    if resolved
                        .as_ref()
                        .is_ok_and(|path| TargetKey::file(path).in_read_only_store())
                        || canonical_root.as_ref().is_some_and(|root| {
                            !resolved.is_ok_and(|path| {
                                path.starts_with(root)
                                    && !crate::diskmap::is_protected_recycle_target(&path)
                            })
                        })
                    {
                        continue;
                    }
                    let Ok(t_meta) = std::fs::symlink_metadata(&target) else {
                        files.incomplete = true;
                        continue;
                    };
                    if !has_directory_markers(&target, &t_meta, &files.directory_markers) {
                        continue;
                    }
                    // A query for a single log must never recurse into a directory
                    // someone happened to name SquirrelSetup.log.
                    if t_meta.is_file() {
                        record_file_with_meta(
                            &target,
                            Some(&t_meta),
                            files,
                            seen_paths,
                            sys.is_admin,
                            probe_budget,
                        );
                    } else if !files.require_single_link
                        && t_meta.is_dir()
                        && (t_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) == 0
                    {
                        walk_dir_filtered(
                            &target,
                            &root_dir,
                            &expanded_exclusions,
                            allow_dirs,
                            allow_dirs,
                            sys.is_admin,
                            files,
                            seen_paths,
                            removable_dirs,
                            probe_budget,
                        );
                    }
                }
            }
        }
    }
}

fn has_directory_markers(path: &Path, meta: &std::fs::Metadata, markers: &[String]) -> bool {
    if markers.is_empty() {
        return true;
    }
    meta.is_dir()
        && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
        && path.ancestors().skip(1).all(|parent| {
            parent.symlink_metadata().is_ok_and(|metadata| {
                metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            })
        })
        && markers.iter().all(|marker| {
            let marker_name = marker.trim_end_matches(['\\', '/']);
            let mut components = Path::new(marker_name).components();
            if !matches!(components.next(), Some(Component::Normal(_)))
                || components.next().is_some()
            {
                return false;
            }
            path.join(marker_name)
                .symlink_metadata()
                .is_ok_and(|entry| {
                    entry.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                        && if marker.ends_with(['\\', '/']) {
                            entry.is_dir()
                        } else {
                            entry.is_file()
                        }
                })
        })
}

fn has_leaf_wildcard(path: &str) -> bool {
    let norm = path.replace('/', "\\");
    if let Some(last) = norm.rsplit('\\').next() {
        last.contains('*') || last.contains('?')
    } else {
        false
    }
}

fn flags_allows_dirs(flags: &str) -> bool {
    if flags.trim().is_empty() {
        return true;
    }
    flags
        .split('|')
        .any(|f| f.trim().eq_ignore_ascii_case("Directory"))
}

#[allow(clippy::too_many_arguments)]
fn walk_dir_filtered(
    dir: &Path,
    anchor_root: &Path,
    exclusions: &[String],
    allow_dirs: bool,
    remove_self: bool,
    sys_is_admin: bool,
    files: &mut CollectedFiles<'_>,
    seen_paths: &mut HashSet<TargetKey>,
    removable_dirs: &mut Vec<CleanupPath>,
    probe_budget: &mut usize,
) {
    let mut walker = WalkDir::new(dir).follow_links(false).into_iter();
    while !files.cancelled() {
        let Some(entry) = walker.next() else {
            break;
        };
        let Ok(entry) = entry else {
            files.incomplete = true;
            continue;
        };
        let path = entry.path();
        let is_dir = entry.file_type().is_dir();
        // A broad scan can start above a protected subtree. Do not enumerate
        // its contents or queue even empty component directories for removal.
        if is_dir && TargetKey::file(path).in_read_only_store() {
            walker.skip_current_dir();
            continue;
        }
        let unsafe_link = entry.path_is_symlink()
            || (is_dir
                && !entry
                    .metadata()
                    .is_ok_and(|meta| meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0));
        if path != dir && (unsafe_link || is_excluded(path, anchor_root, exclusions)) {
            files.incomplete |= unsafe_link;
            if is_dir {
                walker.skip_current_dir();
            }
            continue;
        }
        if entry.file_type().is_file() {
            let meta = entry.metadata().ok();
            record_file_with_meta(
                path,
                meta.as_ref(),
                files,
                seen_paths,
                sys_is_admin,
                probe_budget,
            );
        } else if is_dir && allow_dirs && !files.preview_only && (path != dir || remove_self) {
            removable_dirs.push(files.cleanup_path(path));
        }
    }
}

fn is_excluded(path: &Path, anchor_root: &Path, exclusions: &[String]) -> bool {
    if exclusions.is_empty() {
        return false;
    }
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let rel = path
        .strip_prefix(anchor_root)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| file_name.clone());

    for ex in exclusions {
        if wildcard_match_ci(ex, &file_name) || wildcard_match_ci(ex, &rel) {
            return true;
        }
    }
    false
}

fn record_file_with_meta(
    path: &Path,
    meta: Option<&std::fs::Metadata>,
    files: &mut CollectedFiles<'_>,
    seen_paths: &mut HashSet<TargetKey>,
    sys_is_admin: bool,
    probe_budget: &mut usize,
) {
    let owned;
    let meta = match (files.require_single_link, meta) {
        (true, _) => {
            let sharing = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
            let Ok(file) = open_for_verification(path, false, 0, sharing) else {
                files.incomplete = true;
                return;
            };
            let Ok(metadata) = file.metadata() else {
                files.incomplete = true;
                return;
            };
            if !metadata.is_file()
                || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || !single_link(&file)
            {
                files.incomplete = true;
                return;
            }
            owned = metadata;
            &owned
        }
        (false, Some(meta)) => meta,
        (false, None) => {
            let Ok(meta) = std::fs::symlink_metadata(path) else {
                files.incomplete = true;
                return;
            };
            owned = meta;
            &owned
        }
    };
    if !old_enough(meta, files.modified_before) {
        // Keep young files entirely outside the preview, the shared target
        // index and execution. They only contribute to the rule's size.
        if files.preview_only {
            if meta.modified().is_err()
                || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                files.incomplete = true;
            } else {
                let key = TargetKey::file(path);
                if !key.in_read_only_store() && session_data::allows(&key, files.archive_rule) {
                    files.deferred.insert(key, meta.len());
                }
            }
        }
        return;
    }
    let reparse = meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    record_file_with_size(
        path,
        meta.len(),
        reparse,
        files,
        seen_paths,
        sys_is_admin,
        probe_budget,
    );
}

fn old_enough(meta: &std::fs::Metadata, cutoff: Option<SystemTime>) -> bool {
    cutoff.is_none_or(|cutoff| meta.modified().is_ok_and(|modified| modified <= cutoff))
}

fn record_file_with_size(
    path: &Path,
    size_bytes: u64,
    reparse: bool,
    files: &mut CollectedFiles<'_>,
    seen_paths: &mut HashSet<TargetKey>,
    sys_is_admin: bool,
    probe_budget: &mut usize,
) {
    let path_str = path.to_string_lossy().into_owned();
    let key = TargetKey::file(path);
    if key.in_read_only_store() || !session_data::allows(&key, files.archive_rule) {
        return;
    }
    let io_probe = !reparse && (*probe_budget > 0 || size_bytes >= 4 * 1024 * 1024);
    let Some((size_bytes, status, reason)) =
        files.observe(&key, seen_paths, size_bytes, io_probe, || {
            if reparse {
                (
                    FileStatus::Protected,
                    Some("Windows reparse point".to_string()),
                )
            } else if io_probe {
                if *probe_budget > 0 {
                    *probe_budget -= 1;
                }
                diagnose_file(path, &path_str)
            } else {
                diagnose_file_fast(&path_str, sys_is_admin)
            }
        })
    else {
        return;
    };
    files.record(
        key,
        path,
        PreviewFile {
            path: path_str,
            size_bytes,
            status,
            reason,
            locking_processes: Vec::new(),
        },
    );
}

fn diagnose_file_fast(path_str: &str, is_admin: bool) -> (FileStatus, Option<String>) {
    let lower = path_str.to_ascii_lowercase();
    if lower.contains(r"\windows defender\") {
        return (
            FileStatus::Protected,
            Some("Windows Defender self-protection (0x5)".to_string()),
        );
    }
    if lower.contains(r"\windows\assembly\nativeimages_") {
        return (
            FileStatus::Protected,
            Some("Protected .NET NativeImages ACL (0x5)".to_string()),
        );
    }
    if !is_admin
        && (lower.contains(r"\windows\installer\")
            || lower.contains(r"\windows\winsxs\")
            || lower.contains(r"\windows\system32\"))
    {
        return (
            FileStatus::Protected,
            Some("Administrator privileges required for system folder".to_string()),
        );
    }
    (FileStatus::Ready, None)
}

fn diagnose_file(path: &Path, path_str: &str) -> (FileStatus, Option<String>) {
    let lower = path_str.to_ascii_lowercase();
    if lower.contains(r"\windows defender\") {
        return (
            FileStatus::Protected,
            Some("Windows Defender self-protection (0x5)".to_string()),
        );
    }
    if lower.contains(r"\windows\assembly\nativeimages_") {
        return (
            FileStatus::Protected,
            Some("Protected .NET NativeImages ACL (0x5)".to_string()),
        );
    }

    // Match the review handle, including Windows long-path handling for deep
    // content-addressed caches and the no-follow flag on the final component.
    let err = match crate::file_stamp::open_for_verification(path, false, DELETE, 0) {
        Ok(_) => return (FileStatus::Ready, None),
        Err(error) => error.raw_os_error().unwrap_or_default() as u32,
    };
    if err == ERROR_SHARING_VIOLATION || err == ERROR_LOCK_VIOLATION {
        (
            FileStatus::Locked,
            Some(format!("In use by another process (0x{:X})", err)),
        )
    } else if err == ERROR_ACCESS_DENIED {
        (
            FileStatus::Protected,
            Some("Access denied / system ACL protected (0x5)".to_string()),
        )
    } else {
        (
            FileStatus::Protected,
            Some(format!("Restricted handle (0x{:X})", err)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{CleanupScan, Condition};
    use std::collections::HashMap;
    use std::fs::{self, File};
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;

    #[test]
    fn cleanup_preview_caps_details_without_losing_totals() {
        let mut files = CollectedFiles {
            preview_only: true,
            ..CollectedFiles::default()
        };
        for id in 0..250 {
            files.push_preview(PreviewFile {
                path: id.to_string(),
                size_bytes: if id == 249 { 10 } else { 1 },
                status: if id == 249 {
                    FileStatus::Locked
                } else {
                    FileStatus::Ready
                },
                reason: None,
                locking_processes: Vec::new(),
            });
        }
        files.trim_preview();

        assert_eq!(files.items.len(), MAX_PREVIEW_FILES);
        assert_eq!(files.items[0].path, "249");
        assert_eq!(files.items[1].path, "0");
        assert_eq!(files.items.last().unwrap().path, "98");
        assert_eq!(files.ready.count, 249);
        assert_eq!(files.ready.bytes, 249);
        assert_eq!(files.locked.count, 1);
        assert_eq!(files.locked.bytes, 10);
    }

    fn test_rule(id: &str, root: &Path, excluded: &[&str]) -> CleanupRule {
        CleanupRule {
            id: id.to_string(),
            name: LocalizedText {
                zh: "测试规则".into(),
                en: "Test Rule".into(),
            },
            group: LocalizedText {
                zh: "临时文件".into(),
                en: "Temp".into(),
            },
            description: LocalizedText {
                zh: "".into(),
                en: "".into(),
            },
            warning: None,
            level: 3,
            work: None,
            source: "test".to_string(),
            scans: vec![CleanupScan {
                work: 1,
                scan_type: None,
                name_override: None,
                description_override: None,
                warning_override: None,
                applicable: Condition::True,
                named_applicables: HashMap::new(),
                actions: vec![Action::General {
                    root_path: root.to_string_lossy().into_owned(),
                    flags: "Directory|File".to_string(),
                    id: None,
                    queries: Vec::new(),
                    excluded: excluded.iter().map(|name| name.to_string()).collect(),
                    min_age_days: None,
                    directory_markers: Vec::new(),
                }],
                rescan: false,
                restart: None,
            }],
        }
    }

    #[test]
    fn installer_inventory_is_read_only_even_for_explicit_ids_and_legacy_catalogs() {
        assert_read_only_inventories(&["clean-016", "clean-060"]);
    }

    #[test]
    fn assembly_inventory_is_read_only_even_for_explicit_ids_and_legacy_catalogs() {
        assert_read_only_inventories(&["clean-026"]);
    }

    fn assert_read_only_inventories(ids: &[&str]) {
        let catalog = crate::catalog::parse_embedded_catalog().unwrap();
        let mut sys = SystemInfo::collect();
        sys.is_admin = true;
        let root = std::env::temp_dir().join(format!(
            "dismnext-inventory-{}-{}",
            ids[0],
            std::process::id()
        ));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("keep.msi"), b"keep").unwrap();
        for &id in ids {
            let old = test_rule(id, &root, &[]);
            let mut current = catalog
                .cleanup_rules
                .iter()
                .find(|r| r.id == id)
                .unwrap()
                .clone();
            current.scans[0].applicable = Condition::True;
            let mut mixed = current.clone();
            mixed.id = format!("other-{id}");
            mixed.scans[0].actions.push(old.scans[0].actions[0].clone());
            let scan = scan_rule_preview(&current, &sys);
            assert!(scan.applicable && scan.is_system_task);
            assert!(scan
                .system_task_proc
                .as_deref()
                .is_some_and(is_deferred_system_task_proc));
            assert!(scan.system_task_hint.is_some() && scan.preview_files.is_empty());
            if id == "clean-026" {
                assert_eq!(
                    scan.system_task_proc.as_deref(),
                    Some("BuiltinAssemblyInventory")
                );
                assert!(scan.system_task_hint.as_ref().unwrap().zh.contains("只读"));
            }
            assert_eq!((scan.cleanable_count, scan.cleanable_bytes), (0, 0));
            assert!(!scan_rule(&old, &sys).applicable);
            assert!(!scan_rule(&mixed, &sys).applicable);
            for rule in [current, old, mixed] {
                let ids = [rule.id.clone()];
                let rules = [rule];
                let batch = scan_all_with_summary(&rules, &sys);
                assert_eq!(batch.summary.cleanable_bytes, 0);
                assert!(execute_cleanup(&rules, &ids, &sys, true)
                    .outcomes
                    .is_empty());
                let (_, review) = ReviewedCleanup::prepare(&rules, &ids, &sys);
                assert!(review.outcomes.is_empty());
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn installer_and_assembly_targets_are_excluded_before_diagnosis_under_any_rule() {
        let windows = crate::win_util::windows_dir_or_default();
        let mut files = CollectedFiles::default();
        let mut seen = HashSet::new();
        let mut budget = 2;
        for tail in [
            r"INSTALLER\fake.msi",
            r"Temp\..\Installer\fake.msp",
            r"Installer\$PatchCache$\fake.dll",
            r"ASSEMBLY\GAC_MSIL\sample\fake.dll",
            r"assembly\NativeImages_v4.0.30319_64\sample.ni.dll",
            r"temp\..\Assembly\tmp\fake.tmp",
            r"Microsoft.NET\Assembly\GAC_64\fake.dll",
        ] {
            record_file_with_size(
                &windows.join(tail),
                512,
                false,
                &mut files,
                &mut seen,
                true,
                &mut budget,
            );
        }
        assert!(files.targets.is_empty() && seen.is_empty());
        assert_eq!(budget, 2);
        assert!(!TargetKey::file(&windows.join(r"InstallerOther\a.msi")).in_read_only_store());
        assert!(!TargetKey::file(&windows.join(r"AssemblyOther\a.dll")).in_read_only_store());
        assert!(!TargetKey::file(&windows.join(r"Temp\assembly\a.dll")).in_read_only_store());
    }

    #[test]
    fn upgrading_a_shared_file_probe_does_not_count_a_second_file() {
        let progress = ScanProgress::default();
        let index = ScanIndex {
            progress: Some(&progress),
            ..Default::default()
        };
        let key = TargetKey::File("shared.tmp".into());
        index
            .observe(&key, 0, 1, false, || (FileStatus::Ready, None))
            .unwrap();
        let (_, status, _) = index
            .observe(&key, 1, 1, true, || (FileStatus::Locked, None))
            .unwrap();
        assert!(matches!(status, FileStatus::Locked));
        let snapshot = serde_json::to_value(progress.snapshot()).unwrap();
        assert_eq!(snapshot["processed_files"], 1);
    }

    #[test]
    fn overlapping_rules_share_one_target_even_outside_the_preview() {
        let base = std::env::temp_dir().join(format!("dismnext_overlap_{}", std::process::id()));
        let nested = base.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let shared = nested.join("shared.tmp");
        let only_b = nested.join("only-b.tmp");
        fs::write(&shared, [0]).unwrap();
        fs::write(&only_b, [0; 3]).unwrap();
        for index in 0..110 {
            fs::write(base.join(format!("cache-{index}.tmp")), [0; 2]).unwrap();
        }

        let rule_a = test_rule("a", &base, &["only-b.tmp"]);
        let rule_b = test_rule("b", &nested, &[]);
        let mut rule_c = test_rule("c", &shared, &[]);
        let repeated = rule_c.scans[0].actions[0].clone();
        rule_c.scans[0].actions.push(repeated);
        let rules = [rule_a, rule_b, rule_c];
        let sys = SystemInfo::collect();

        let progress = ScanProgress::default();
        let batch = scan_all_with_progress(&rules, &sys, &progress).unwrap();
        let snapshot = serde_json::to_value(progress.snapshot()).unwrap();
        assert_eq!(snapshot["processed_files"], 112);
        assert_eq!(snapshot["phase"], "finishing");
        progress.cancel();
        assert!(scan_all_with_progress(&rules, &sys, &progress)
            .unwrap_err()
            .is::<crate::scan_progress::ScanCancelled>());
        assert_eq!(
            batch
                .items
                .iter()
                .map(|rule| rule.cleanable_bytes)
                .collect::<Vec<_>>(),
            [221, 4, 1]
        );
        assert!(batch.items[0]
            .preview_files
            .iter()
            .all(|file| !file.path.ends_with("shared.tmp")));
        assert_eq!(batch.summary.cleanable_bytes, 224);
        assert_eq!(batch.summary.overlaps.len(), 1);
        assert_eq!(batch.summary.overlaps[0].rule_ids, ["a", "b", "c"]);
        assert_eq!(batch.summary.overlaps[0].cleanable_bytes, 1);

        let selected = ["b".into(), "c".into()];
        let dry = execute_cleanup(&rules, &selected, &sys, true);
        assert_eq!(dry.total_deleted_bytes, 4);
        assert_eq!(dry.total_deleted_files, 2);
        assert_eq!(dry.outcomes[0].actions.permanent_delete.count, 2);
        assert_eq!(dry.outcomes[0].actions.permanent_delete.bytes, 4);
        assert_eq!(dry.outcomes[1].actions.permanent_delete.count, 0);
        assert!(shared.exists() && only_b.exists());

        let real = execute_cleanup(&rules, &selected, &sys, false);
        assert_eq!(real.history_saved, Some(true));
        let history = serde_json::to_value(crate::cleanup_history::read().unwrap()).unwrap();
        assert_eq!(history["records"].as_array().unwrap().len(), 1);
        assert_eq!(history["records"][0]["estimated_bytes"], 4);
        assert_eq!(history["records"][0]["deleted_bytes"], 4);
        assert_eq!(real.total_deleted_bytes, dry.total_deleted_bytes);
        assert_eq!(real.total_deleted_files, dry.total_deleted_files);
        assert_eq!(real.outcomes[1].deleted_files, 0);
        assert_eq!(real.outcomes[0].actions.permanent_delete.count, 2);
        assert_eq!(real.outcomes[0].actions.recycle.count, 0);
        assert_eq!(real.outcomes[0].actions.remove_driver.count, 0);
        assert!(real
            .outcomes
            .iter()
            .all(|outcome| outcome.failed_files == 0));
        assert!(!shared.exists() && !only_b.exists());
        assert!(nested.exists());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn planned_file_is_rechecked_before_deletion() {
        let path =
            std::env::temp_dir().join(format!("dismnext_recheck_{}.tmp", std::process::id()));
        fs::write(&path, b"keep").unwrap();
        let rules = [test_rule("test", &path, &[])];
        let (plan, preview) =
            ReviewedCleanup::prepare(&rules, &["test".to_string()], &SystemInfo::collect());
        assert_eq!(preview.total_deleted_files, 1);

        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        let result = plan.execute();
        drop(handle);
        assert_eq!(result.outcomes[0].skipped_locked_files, 1);
        assert!(path.exists());
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn reviewed_cleanup_only_applies_to_unchanged_targets() {
        let root = std::env::temp_dir().join(format!("dismnext_review_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("old_empty")).unwrap();
        fs::create_dir(root.join("will_fill")).unwrap();
        fs::create_dir(root.join("will_replace")).unwrap();
        for name in [
            "ready.tmp",
            "replaced.tmp",
            "changed.tmp",
            "missing.tmp",
            "locked.tmp",
            "unlocks.tmp",
        ] {
            fs::write(root.join(name), b"old").unwrap();
        }
        let ready = root.join("ready.tmp");
        let mut permissions = fs::metadata(&ready).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&ready, permissions).unwrap();
        let unlocks = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(root.join("unlocks.tmp"))
            .unwrap();

        let rules = [test_rule("test", &root, &[])];
        let (plan, review) =
            ReviewedCleanup::prepare(&rules, &["test".into()], &SystemInfo::collect());
        assert!(review.dry_run);
        assert_eq!(review.total_deleted_files, 5);
        assert_eq!(review.outcomes[0].review.as_ref().unwrap().directories, 3);
        assert_eq!(review.outcomes[0].skipped_locked_files, 1);
        assert!(ready.exists());
        drop(unlocks);

        let replacement = root.join("new.tmp");
        let replaced = root.join("replaced.tmp");
        let original_time = fs::metadata(&replaced).unwrap().modified().unwrap();
        fs::rename(&replaced, root.join("moved.tmp")).unwrap();
        fs::write(&replaced, b"new").unwrap();
        File::options()
            .write(true)
            .open(&replaced)
            .unwrap()
            .set_modified(original_time)
            .unwrap();
        fs::write(&replacement, b"new").unwrap();
        let changed = root.join("changed.tmp");
        let changed_time = fs::metadata(&changed).unwrap().modified().unwrap();
        fs::write(&changed, b"new").unwrap();
        File::options()
            .write(true)
            .open(&changed)
            .unwrap()
            .set_modified(changed_time)
            .unwrap();
        fs::remove_file(root.join("missing.tmp")).unwrap();
        fs::write(root.join("will_fill/new.tmp"), b"new").unwrap();
        fs::rename(root.join("will_replace"), root.join("moved_dir")).unwrap();
        fs::create_dir(root.join("will_replace")).unwrap();
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(root.join("locked.tmp"))
            .unwrap();

        let result = plan.execute();
        drop(locked);
        let outcome = &result.outcomes[0];
        let counts = outcome.review.as_ref().unwrap();
        assert!(!result.dry_run);
        assert_eq!(result.total_deleted_files, 1, "{outcome:?}");
        assert_eq!(result.total_skipped_files, 6, "{outcome:?}");
        assert_eq!(outcome.skipped_locked_files, 2);
        assert_eq!(counts.skipped_missing, 1);
        assert_eq!(counts.skipped_changed, 3);
        assert_eq!(counts.directories, 1);
        assert_eq!(outcome.failed_files, 0, "{outcome:?}");
        assert!(!ready.exists());
        assert!(!root.join("old_empty").exists());
        for name in [
            "new.tmp",
            "moved.tmp",
            "replaced.tmp",
            "changed.tmp",
            "locked.tmp",
            "unlocks.tmp",
            "will_fill/new.tmp",
            "will_replace",
            "moved_dir",
        ] {
            assert!(
                root.join(name).exists(),
                "Target should have survived: {name}"
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn versioned_cleanup_requires_local_version_and_rechecks_it_on_confirmation() {
        let root = std::env::temp_dir().join(format!("dismnext_browser_{}", std::process::id()));
        let installed = root.join("installed");
        let unverified = root.join("unverified");
        let old = "0.0.0.1";
        let executable = installed.join("browser.exe");
        let windows = PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        let source = windows.join("System32/kernel32.dll");
        fs::create_dir_all(&installed).unwrap();
        fs::copy(source, &executable).unwrap();
        let current = crate::evaluator::read_file_version_uncached(&executable).unwrap();
        for (dir, version) in [
            (&installed, old),
            (&installed, &current),
            (&installed, "65535.65535.65535.65535"),
            (&installed, "1.2.notes.4"),
            (&unverified, old),
        ] {
            fs::create_dir_all(dir.join(version)).unwrap();
            fs::write(dir.join(version).join("data.tmp"), b"data").unwrap();
        }
        let mut rule = test_rule("browser", &root, &[]);
        rule.scans[0].actions = [&installed, &unverified]
            .into_iter()
            .map(|dir| Action::VersionedDirectory {
                root_path: dir.to_string_lossy().into_owned(),
                version_file: "browser.exe".into(),
            })
            .collect();
        let ids = [rule.id.clone()];
        let sys = SystemInfo::collect();
        let scan = scan_rule(&rule, &sys);
        assert_eq!(scan.cleanable_count, 1);
        assert_eq!(
            Path::new(&scan.preview_files[0].path),
            installed.join(old).join("data.tmp")
        );
        fs::write(unverified.join("browser.exe"), b"no version resource").unwrap();
        assert_eq!(scan_rule(&rule, &sys).cleanable_count, 1);
        fs::copy(&executable, unverified.join("browser.exe")).unwrap();
        assert_eq!(scan_rule(&rule, &sys).cleanable_count, 1);

        let (plan, preview) = ReviewedCleanup::prepare(std::slice::from_ref(&rule), &ids, &sys);
        assert_eq!(preview.total_deleted_files, 1);
        let moved = installed.join("old-browser.exe");
        fs::rename(&executable, &moved).unwrap();
        fs::copy(&moved, &executable).unwrap();
        let result = plan.execute();
        assert_eq!(result.total_deleted_files, 0);
        assert_eq!(
            result.outcomes[0].review.as_ref().unwrap().skipped_changed,
            2
        );
        assert!(installed.join(old).join("data.tmp").exists());

        let result = execute_cleanup(&[rule], &ids, &sys, false);
        assert_eq!(result.total_deleted_files, 1);
        assert!(!installed.join(old).exists());
        assert!(installed.join(current).join("data.tmp").exists());
        assert!(installed.join("65535.65535.65535.65535/data.tmp").exists());
        assert!(installed.join("1.2.notes.4/data.tmp").exists());
        assert!(unverified.join(old).join("data.tmp").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn squirrel_only_considers_an_old_single_link_setup_log() {
        let mut rule = crate::catalog::Catalog::load(None)
            .unwrap()
            .cleanup_rules
            .into_iter()
            .find(|r| r.id == SQUIRREL_LOG_RULE)
            .unwrap();
        let sys = SystemInfo::collect();
        rule.scans[0].applicable = Condition::True;
        let mut scan = select_active_scan(&rule, &sys).unwrap().clone();
        let mut legacy = rule.clone();
        let Action::General { root_path, .. } = &mut legacy.scans[0].actions[0] else {
            unreachable!()
        };
        *root_path = r"%LOCALAPPDATA%\*-updater".into();
        assert!(select_active_scan(&legacy, &sys).is_none());

        // Override the already validated action's root inside the fixture only.
        let root = std::env::temp_dir().join(format!("dismnext_squirrel_{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let Action::General { root_path, .. } = &mut scan.actions[0] else {
            unreachable!()
        };
        *root_path = root.to_string_lossy().into_owned();
        let collect = || collect_scan_targets(&scan, &sys, usize::MAX, false, &rule, None);
        let log = root.join("SquirrelSetup.log");
        let aged = |path: &Path| {
            File::create(path)
                .unwrap()
                .set_modified(SystemTime::now() - Duration::from_secs(8 * 86_400))
                .unwrap();
        };
        fs::create_dir(root.join("pending")).unwrap();
        for name in [
            "pending/SquirrelSetup.log",
            "installer.exe",
            "current.blockmap",
            "update-info.json",
            "notes.log",
        ] {
            aged(&root.join(name));
        }
        fs::write(&log, b"recent").unwrap();
        assert!(collect().files.targets.is_empty());
        aged(&log);
        let result = collect();
        assert!(result.removable_dirs.is_empty());
        assert_eq!(result.files.targets.len(), 1);
        let target = &result.files.targets[0].1;
        assert_eq!(target.path, log);
        assert!(target.require_single_link && target.modified_before.is_some());
        fs::hard_link(&log, root.join("other")).unwrap();
        assert!(collect().files.targets.is_empty());
        fs::remove_file(&log).unwrap();
        fs::create_dir(&log).unwrap();
        aged(&log.join("keep.txt"));
        assert!(collect().files.targets.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rule_filters_keep_recent_files_and_unrecognized_driver_directories() {
        let root =
            std::env::temp_dir().join(format!("dismnext_rule_filters_{}", std::process::id()));
        let temp = root.join("temp");
        let drivers = root.join("drivers");
        fs::create_dir_all(&temp).unwrap();
        let aged = temp.join("old.tmp");
        fs::write(&aged, b"old").unwrap();
        fs::write(temp.join("recent.tmp"), b"recent").unwrap();
        File::options()
            .write(true)
            .open(&aged)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(8 * 86_400))
            .unwrap();
        let marked = drivers.join("extracted");
        let unmarked = drivers.join("personal");
        fs::create_dir_all(marked.join("Display.Driver")).unwrap();
        fs::create_dir_all(&unmarked).unwrap();
        fs::write(marked.join("setup.exe"), b"test").unwrap();
        fs::write(unmarked.join("setup.exe"), b"test").unwrap();
        fs::write(unmarked.join("document.txt"), b"keep").unwrap();

        let mut temp_rule = test_rule("temp", &temp, &[]);
        let Action::General { min_age_days, .. } = &mut temp_rule.scans[0].actions[0] else {
            unreachable!()
        };
        *min_age_days = Some(7);
        let scan = scan_rule(&temp_rule, &SystemInfo::collect());
        assert_eq!(scan.matched_bytes, Some(9));
        assert_eq!((scan.cleanable_bytes, scan.cleanable_count), (3, 1));
        assert_eq!(scan.preview_files.len(), 1);
        let mut driver_rule = test_rule("drivers", &drivers, &[]);
        let Action::General {
            queries,
            directory_markers,
            ..
        } = &mut driver_rule.scans[0].actions[0]
        else {
            unreachable!()
        };
        queries.push("*".into());
        directory_markers.extend(["setup.exe".into(), "Display.Driver\\".into()]);

        let ids = [temp_rule.id.clone(), driver_rule.id.clone()];
        let (plan, preview) =
            ReviewedCleanup::prepare(&[temp_rule, driver_rule], &ids, &SystemInfo::collect());
        assert_eq!(preview.total_deleted_files, 2);
        assert_eq!(plan.execute().total_deleted_files, 2);
        assert!(!aged.exists());
        assert!(temp.join("recent.tmp").exists());
        assert!(!marked.exists());
        assert!(unmarked.join("document.txt").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn target_keys_normalize_windows_path_spellings() {
        let key = TargetKey::file(Path::new(r"C:\Temp\Cache\sample.tmp"));
        assert_eq!(
            key,
            TargetKey::file(Path::new(r"c:/TEMP/cache/./SAMPLE.TMP"))
        );
        assert_eq!(
            key,
            TargetKey::file(Path::new(r"C:\Temp\Cache\nested\..\sample.tmp"))
        );
        assert_eq!(
            key,
            TargetKey::file(Path::new(r"\\?\C:\Temp\Cache\sample.tmp"))
        );
        assert_ne!(
            key,
            TargetKey::file(Path::new(r"C:\Temp\Cache\another.tmp"))
        );
    }

    #[test]
    fn test_scan_exclusion_and_dry_run_vs_execute_in_sandbox() {
        let base = std::env::temp_dir().join(format!("dismnext_clean_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let sub = base.join("cache_dir");
        fs::create_dir_all(&sub).unwrap();

        let keep_file = base.join("keep.ini");
        let junk_a = base.join("junk1.tmp");
        let junk_b = sub.join("junk2.tmp");
        File::create(&keep_file)
            .unwrap()
            .write_all(b"keep")
            .unwrap();
        File::create(&junk_a)
            .unwrap()
            .write_all(b"1234567890")
            .unwrap();
        File::create(&junk_b).unwrap().write_all(b"abcdef").unwrap();

        let rule = test_rule("test-001", &base, &["keep.ini"]);

        let sys = SystemInfo::collect();
        let scan_res = scan_rule(&rule, &sys);
        assert!(scan_res.applicable);
        assert_eq!(scan_res.cleanable_count, 2);
        assert_eq!(scan_res.cleanable_bytes, 16);

        let dry = execute_cleanup(
            std::slice::from_ref(&rule),
            &["test-001".to_string()],
            &sys,
            true,
        );
        assert!(dry.dry_run);
        assert_eq!(dry.total_deleted_files, 2);
        assert!(junk_a.exists() && junk_b.exists() && keep_file.exists());

        let real = execute_cleanup(&[rule], &["test-001".to_string()], &sys, false);
        assert!(!real.dry_run);
        assert_eq!(real.total_deleted_files, 2);
        assert_eq!(real.total_deleted_bytes, 16);
        assert!(!junk_a.exists() && !junk_b.exists());
        assert!(keep_file.exists());
        assert!(base.exists()); // root folder preserved when queries empty

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_catalog_hygiene_no_author_credits_or_empty_descriptions() {
        let catalog = crate::catalog::Catalog::load(None).expect("embedded catalog should load");
        assert_eq!(catalog.base_version, "DismNext 2.0");
        assert!(catalog.cleanup_rules.len() >= 93);

        let contains_by_credit = |s: &str| -> bool {
            let lower = s.to_ascii_lowercase();
            lower.contains("(by ") || lower.contains("（by ") || lower.contains("1002.2")
        };

        for r in &catalog.cleanup_rules {
            assert!(
                matches!(
                    r.source.as_str(),
                    "dismnext-core"
                        | "win11-modern"
                        | "developer-cache"
                        | "app-cache"
                        | "app-installer"
                        | "custom"
                ),
                "Unexpected source '{}' on rule {}",
                r.source,
                r.id
            );
            assert!(
                !r.name.zh.trim().is_empty() && !r.name.en.trim().is_empty(),
                "Rule {} has empty localized name",
                r.id
            );
            assert!(
                !r.description.zh.trim().is_empty() && !r.description.en.trim().is_empty(),
                "Rule {} has empty description",
                r.id
            );
            assert!(
                !contains_by_credit(&r.name.zh)
                    && !contains_by_credit(&r.name.en)
                    && !contains_by_credit(&r.description.zh)
                    && !contains_by_credit(&r.description.en),
                "Rule {} still contains third-party credit or legacy version string",
                r.id
            );
            for s in &r.scans {
                if let Some(ref ov) = s.name_override {
                    assert!(
                        !contains_by_credit(&ov.zh) && !contains_by_credit(&ov.en),
                        "Rule {} scan name_override contains credit",
                        r.id
                    );
                }
            }
        }

        for g in &catalog.optimization_groups {
            for it in &g.items {
                assert!(
                    it.source == "dismnext-core" || it.source == "win11-modern",
                    "Unexpected source '{}' on opt {}",
                    it.source,
                    it.id
                );
                assert!(
                    !it.name.zh.trim().is_empty() && !it.name.en.trim().is_empty(),
                    "Opt {} has empty localized name",
                    it.id
                );
                assert!(
                    !contains_by_credit(&it.name.zh) && !contains_by_credit(&it.name.en),
                    "Opt {} still contains third-party credit: {} / {}",
                    it.id,
                    it.name.zh,
                    it.name.en
                );
            }
        }
    }
}
#[test]
fn slow_diagnosis_does_not_hold_the_shard_and_is_shared_by_rules() {
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    let index = ScanIndex::default();
    let first = TargetKey::File("first".into());
    let shard = index.hasher.hash_one(&first) as usize % INDEX_SHARDS;
    let second = (0..)
        .map(|number| TargetKey::File(format!("other-{number}")))
        .find(|key| index.hasher.hash_one(key) as usize % INDEX_SHARDS == shard)
        .unwrap();
    let (started, wait_started) = mpsc::channel();
    let (release, wait_release) = mpsc::channel();
    let (done, wait_done) = mpsc::channel();
    thread::scope(|scope| {
        let index = &index;
        let first = &first;
        scope.spawn(move || {
            index.observe(first, 0, 7, true, || {
                started.send(()).unwrap();
                wait_release.recv().unwrap();
                (FileStatus::Locked, None)
            });
        });
        wait_started.recv().unwrap();
        scope.spawn(move || {
            let result = index.observe(&second, 0, 5, false, || (FileStatus::Ready, None));
            done.send(result).unwrap();
        });
        let shared = scope.spawn(|| {
            index.observe(first, 1, 8, true, || {
                panic!("only one rule may probe the target")
            })
        });
        let independent = wait_done.recv_timeout(Duration::from_secs(2));
        release.send(()).unwrap();
        assert!(matches!(
            independent.unwrap(),
            Some((5, FileStatus::Ready, _))
        ));
        assert!(matches!(
            shared.join().unwrap(),
            Some((7, FileStatus::Locked, _))
        ));
    });
}
