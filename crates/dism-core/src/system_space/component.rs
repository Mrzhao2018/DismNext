//! Read-only WinSxS analysis. DISM's rounded sizes are not byte counts and
//! its "shared" size is already included in the actual size.
use crate::cleaner::CleanupLease;
use crate::maintenance::{run_system_command, CommandResult, MaintenanceProgress};
use crate::scan_progress::ScanProgress;
use anyhow::Result;
use serde::Serialize;
use std::thread;
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(180);
const ARGS: &[&str] = &[
    "/Online",
    "/English",
    "/Cleanup-Image",
    "/AnalyzeComponentStore",
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ComponentStatus {
    Ready,
    Partial,
    RequiresAdmin,
    Busy,
    #[default]
    Unavailable,
    Timeout,
}

#[derive(Debug, Default, Serialize)]
pub struct ComponentAnalysis {
    pub status: ComponentStatus,
    pub actual_size: Option<String>,
    pub shared_size: Option<String>,
    pub backups_size: Option<String>,
    pub cache_size: Option<String>,
    pub last_cleanup: Option<String>,
    pub reclaimable_packages: Option<u64>,
    pub recommended: Option<bool>,
}

impl ComponentAnalysis {
    fn empty(status: ComponentStatus) -> Self {
        Self {
            status,
            ..Self::default()
        }
    }
}

pub(super) fn analyze(progress: &ScanProgress) -> Result<ComponentAnalysis> {
    analyze_with(
        progress,
        crate::sysinfo::is_administrator(),
        TIMEOUT,
        CleanupLease::try_acquire,
        |task| run_system_command("dism.exe", ARGS, Some(task)),
    )
}

fn analyze_with<L>(
    progress: &ScanProgress,
    elevated: bool,
    timeout: Duration,
    acquire: impl FnOnce() -> Result<L>,
    run: impl FnOnce(&MaintenanceProgress) -> Result<CommandResult> + Send,
) -> Result<ComponentAnalysis> {
    progress.check()?;
    if !elevated {
        return Ok(ComponentAnalysis::empty(ComponentStatus::RequiresAdmin));
    }
    // The Windows mutex must be released on its acquiring thread, after join.
    let Ok(_lease) = acquire() else {
        return Ok(ComponentAnalysis::empty(ComponentStatus::Busy));
    };
    progress.check()?;
    // Use a private maintenance job so cancellation stops its process tree.
    // Never expose its output, snapshots, or command errors to scan clients.
    let task = MaintenanceProgress::default();
    let started = Instant::now();
    thread::scope(|scope| {
        let Ok(worker) = thread::Builder::new()
            .name("component-analysis".into())
            .spawn_scoped(scope, || {
                let output = run(&task);
                (started.elapsed(), output)
            })
        else {
            return Ok(ComponentAnalysis::default());
        };
        let mut timed_out = false;
        while !worker.is_finished() {
            let remaining = timeout.saturating_sub(started.elapsed());
            if progress.is_cancelled() || remaining.is_zero() {
                timed_out = remaining.is_zero();
                task.cancel();
                break;
            }
            thread::sleep(remaining.min(Duration::from_millis(50)));
        }
        let result = worker.join();
        progress.check()?;
        // The worker can finish between the deadline and our next poll.
        if timed_out || matches!(&result, Ok((elapsed, _)) if *elapsed >= timeout) {
            return Ok(ComponentAnalysis::empty(ComponentStatus::Timeout));
        }
        Ok(match result {
            Ok((_, Ok(CommandResult { code: 0, output }))) => parse(&output),
            _ => ComponentAnalysis::default(),
        })
    })
}

fn field<'a>(output: &'a str, label: &str) -> Option<&'a str> {
    let mut values = output.split(['\r', '\n']).filter_map(|line| {
        let (key, value) = line.trim_start_matches('\u{feff}').split_once(':')?;
        key.trim().eq_ignore_ascii_case(label).then(|| value.trim())
    });
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

fn digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit())
}

fn size(value: &str) -> Option<String> {
    let mut parts = value.split_whitespace();
    let number = parts.next()?;
    let unit = parts.next()?;
    if parts.next().is_some()
        || number.len() > 24
        || unit.len() > 5
        || !matches!(
            unit.to_ascii_lowercase().as_str(),
            "b" | "byte" | "bytes" | "kb" | "mb" | "gb" | "tb" | "pb"
        )
    {
        return None;
    }
    let valid = match number.split_once(['.', ',']) {
        Some((whole, fraction)) => digits(whole) && digits(fraction),
        None => digits(number),
    };
    valid.then(|| format!("{number} {unit}"))
}

fn cleanup_date(value: &str) -> Option<String> {
    if value.eq_ignore_ascii_case("never") {
        return Some("Never".into());
    }
    if value.len() == 19
        && chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").is_ok()
    {
        return Some(value.into());
    }
    if value.len() == 10 && chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok() {
        return Some(value.into());
    }
    None
}

fn parse(output: &str) -> ComponentAnalysis {
    let mut analysis = ComponentAnalysis {
        actual_size: field(output, "Actual Size of Component Store").and_then(size),
        shared_size: field(output, "Shared with Windows").and_then(size),
        backups_size: field(output, "Backups and Disabled Features").and_then(size),
        cache_size: field(output, "Cache and Temporary Data").and_then(size),
        last_cleanup: field(output, "Date of Last Cleanup").and_then(cleanup_date),
        reclaimable_packages: field(output, "Number of Reclaimable Packages")
            .filter(|value| digits(value))
            .and_then(|value| value.parse().ok()),
        recommended: field(output, "Component Store Cleanup Recommended").and_then(|value| {
            if value.eq_ignore_ascii_case("yes") {
                Some(true)
            } else if value.eq_ignore_ascii_case("no") {
                Some(false)
            } else {
                None
            }
        }),
        ..ComponentAnalysis::default()
    };
    let present = [
        analysis.actual_size.is_some(),
        analysis.shared_size.is_some(),
        analysis.backups_size.is_some(),
        analysis.cache_size.is_some(),
        analysis.last_cleanup.is_some(),
        analysis.reclaimable_packages.is_some(),
        analysis.recommended.is_some(),
    ];
    analysis.status = if present.iter().all(|&v| v) {
        ComponentStatus::Ready
    } else if present.iter().any(|&v| v) {
        ComponentStatus::Partial
    } else {
        ComponentStatus::Unavailable
    };
    analysis
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan_progress::ScanCancelled;
    use std::sync::Arc;

    const SAMPLE: &str = "\
        Windows Explorer Reported Size of Component Store : 30.53 GB\r\n\
        Actual Size of Component Store : 12.10 GB\r\n\
            Shared with Windows : 10.52 GB\r\n\
            Backups and Disabled Features : 1.58 GB\r\n\
            Cache and Temporary Data : 0 Bytes\r\n\
        Date of Last Cleanup : 2026-03-14 09:26:53\r\n\
        Number of Reclaimable Packages : 0\r\n\
        Component Store Cleanup Recommended : No\r\n";

    #[test]
    fn reads_only_the_named_fields_and_preserves_units() {
        let result = parse(SAMPLE);
        assert_eq!(result.status, ComponentStatus::Ready);
        assert_eq!(result.actual_size.as_deref(), Some("12.10 GB"));
        assert_eq!(result.shared_size.as_deref(), Some("10.52 GB"));
        assert_eq!(result.backups_size.as_deref(), Some("1.58 GB"));
        assert_eq!(result.cache_size.as_deref(), Some("0 Bytes"));
        assert_eq!(result.last_cleanup.as_deref(), Some("2026-03-14 09:26:53"));
        assert_eq!(result.reclaimable_packages, Some(0));
        assert_eq!(result.recommended, Some(false));

        let result = parse(
            "  Actual Size of Component Store : 671,45 MB\r\
            Component Store Cleanup Recommended: YES\n\
            Number of Reclaimable Packages : 11",
        );
        assert_eq!(result.status, ComponentStatus::Partial);
        assert_eq!(result.actual_size.as_deref(), Some("671,45 MB"));
        assert_eq!(result.reclaimable_packages, Some(11));
        assert_eq!(result.recommended, Some(true));
        assert!(result.shared_size.is_none());
    }

    #[test]
    fn invalid_duplicate_and_unrecognized_values_do_not_escape_the_parser() {
        let result = parse(
            "Windows Explorer Reported Size of Component Store : 38 GB\n\
            Actual Size of Component Store : 1 GB\nActual Size of Component Store : 2 GB\n\
            Shared with Windows : 10 GB secret.log\n\
            Cache and Temporary Data : -1 MB\n\
            Backups and Disabled Features : 1..01 GB\n\
            Date of Last Cleanup : C:\\Users\\secret\\dism.log\n\
            Number of Reclaimable Packages : 18446744073709551616\n\
            Component Store Cleanup Recommended : Maybe",
        );
        assert_eq!(result.status, ComponentStatus::Unavailable);
        assert!(!serde_json::to_string(&result).unwrap().contains("secret"));
        assert_eq!(parse("unsupported").status, ComponentStatus::Unavailable);
    }

    #[test]
    fn standard_users_busy_and_pre_cancelled_scans_never_start_a_command() {
        let progress = ScanProgress::default();
        let never = |_: &MaintenanceProgress| panic!("unexpected command");
        let acquire = || -> Result<()> { panic!("unexpected lease") };
        let user = analyze_with(&progress, false, TIMEOUT, acquire, never).unwrap();
        assert_eq!(
            serde_json::to_value(user).unwrap()["status"],
            "requires_admin"
        );
        let busy = analyze_with(
            &progress,
            true,
            TIMEOUT,
            || -> Result<()> { anyhow::bail!("busy") },
            never,
        );
        assert_eq!(busy.unwrap().status, ComponentStatus::Busy);
        progress.cancel();
        let error = analyze_with(&progress, true, TIMEOUT, acquire, never).unwrap_err();
        assert!(error.is::<ScanCancelled>());
    }

    #[test]
    fn command_failures_do_not_publish_raw_output() {
        let result = analyze_with(
            &ScanProgress::default(),
            true,
            TIMEOUT,
            || Ok(()),
            |_| anyhow::bail!("secret diagnostic output: {SAMPLE}"),
        )
        .unwrap();
        assert_eq!(result.status, ComponentStatus::Unavailable);
        assert!(!serde_json::to_string(&result).unwrap().contains("secret"));
    }

    #[test]
    fn cancellation_and_deadline_stop_the_private_job_before_releasing_the_lease() {
        for cancel in [false, true] {
            let progress = ScanProgress::default();
            let lease = Arc::new(());
            let mut stopped_with_lease = false;
            let result = analyze_with(
                &progress,
                true,
                Duration::from_millis(100),
                || Ok(lease.clone()),
                |task| {
                    if cancel {
                        progress.cancel();
                    }
                    let start = Instant::now();
                    while !task.is_cancelled() && start.elapsed() < Duration::from_secs(3) {
                        thread::sleep(Duration::from_millis(5));
                    }
                    stopped_with_lease = task.is_cancelled() && Arc::strong_count(&lease) == 2;
                    anyhow::bail!("fake job stopped")
                },
            );
            assert!(stopped_with_lease);
            assert_eq!(Arc::strong_count(&lease), 1);
            if cancel {
                assert!(result.unwrap_err().is::<ScanCancelled>());
            } else {
                assert_eq!(result.unwrap().status, ComponentStatus::Timeout);
            }
        }
    }
}
