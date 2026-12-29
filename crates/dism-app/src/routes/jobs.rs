use super::Request;
use super::{parse_query_param, read_json_body, unknown_endpoint};
use crate::scan_jobs::{JobLabel, ScanLane};
use crate::state::AppState;
use crate::state::MaintenanceGuard;
use anyhow::Result;
use dism_core::catalog::CleanupScope;
use dism_core::cleaner::{scan_all_with_progress, scan_application_inventory, CleanupLease};
use dism_core::disk_history::DiskHistory;
use dism_core::diskmap::{analyze_path_with_options, find_duplicate_files_with_progress};
use dism_core::features::{list_optional_features, set_feature_enabled_with_progress};
use dism_core::maintenance::MaintenanceProgress;
use dism_core::path_recycle::{
    recycle_reviewed_path_with_progress, review_recycle_path_with_progress, RecycleTarget,
};
use dism_core::rescue::run_rescue_action_with_progress;
use dism_core::systasks::run_system_task_with_progress;
use dism_core::SystemInfo;
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Instant,
};
use tiny_http::Method;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AppSpaceRequest {
    #[serde(default)]
    package_hints: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SystemSpaceRequest {}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ScanRequest {
    SystemSpace(SystemSpaceRequest),
    AppSpace(AppSpaceRequest),
    DeveloperComponents,
    WindowsApps {
        #[serde(default)]
        package_hints: Vec<String>,
    },
    DiskAnalysis {
        path: String,
        max_depth: Option<usize>,
        #[serde(default)]
        measure_allocation: bool,
        #[serde(default)]
        save_history: bool,
    },
    DuplicateFiles {
        path: String,
        min_size_bytes: Option<u64>,
    },
    CleanupRules {
        #[serde(default)]
        scope: CleanupScope,
    },
    RecycleReview {
        path: PathBuf,
        is_dir: bool,
        scan_started_at: String,
    },
    RecyclePath(RecycleTarget),
}

#[derive(Deserialize)]
struct CancelScanReq {
    id: u64,
}

pub(super) fn handle(
    req: &mut Request,
    path: &str,
    query: &str,
    state: &Arc<AppState>,
) -> Result<serde_json::Value> {
    match (req.method(), path) {
        (&Method::Post, "/api/maintenance/start") => {
            let payload: StartMaintenanceRequest = read_json_body(req)?;
            let label = payload.label()?;
            let request = payload.request;
            let app = Arc::clone(state);
            let id =
                state
                    .maintenance_jobs
                    .start_named(ScanLane::Default, label, move |progress| {
                        run_maintenance(&app, request, progress)
                    })?;
            Ok(serde_json::json!({ "id": id }))
        }
        (&Method::Get, "/api/maintenance/active") => Ok(state.maintenance_jobs.maintenance_jobs()),
        (&Method::Get, "/api/maintenance/status") => {
            let id = parse_query_param(query, "id")
                .ok_or_else(|| anyhow::anyhow!("Missing ?id= parameter"))?
                .parse()?;
            state.maintenance_jobs.status(id)
        }
        (&Method::Post, "/api/maintenance/cancel") => {
            let payload: CancelScanReq = read_json_body(req)?;
            state.maintenance_jobs.cancel(payload.id)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        (&Method::Post, "/api/scans/start") => {
            let payload: ScanRequest = read_json_body(req)?;
            let lane = match &payload {
                ScanRequest::DiskAnalysis { .. } => ScanLane::DiskAnalysis,
                ScanRequest::DuplicateFiles { .. } => ScanLane::Duplicates,
                ScanRequest::CleanupRules { .. } => ScanLane::CleanupRules,
                ScanRequest::AppSpace(_) => ScanLane::AppSpace,
                ScanRequest::SystemSpace(_) => ScanLane::SystemSpace,
                ScanRequest::DeveloperComponents => ScanLane::DeveloperComponents,
                ScanRequest::WindowsApps { .. } => ScanLane::WindowsApps,
                ScanRequest::RecycleReview { .. } | ScanRequest::RecyclePath(_) => {
                    ScanLane::Recycle
                }
            };
            let app = Arc::clone(state);
            let id = state.scan_jobs.start(lane, move |progress| match payload {
                ScanRequest::SystemSpace(_) => {
                    let report = dism_core::system_space::scan_system_space(progress)?;
                    Ok(serde_json::to_value(report)?)
                }
                ScanRequest::AppSpace(req) => {
                    let report = dism_core::app_space::scan_app_space_with_hints(progress, &req.package_hints)?;
                    Ok(serde_json::to_value(report)?)
                }
                ScanRequest::WindowsApps { package_hints } => {
                    let report = dism_core::windows_apps::scan_windows_apps(progress, &package_hints)?;
                    Ok(serde_json::to_value(report)?)
                }
                ScanRequest::DeveloperComponents => {
                    let result = dism_core::components::scan_developer_components(progress)?;
                    Ok(serde_json::to_value(result)?)
                }
                ScanRequest::DiskAnalysis {
                    path,
                    max_depth,
                    measure_allocation,
                    save_history,
                } => {
                    if save_history {
                        let (report, item) = DiskHistory::user_default().analyze(
                            Path::new(path.trim()),
                            max_depth.unwrap_or(4),
                            measure_allocation,
                            progress,
                        )?;
                        let mut result = serde_json::to_value(report)?;
                        result["history_item"] = serde_json::to_value(item)?;
                        return Ok(result);
                    }
                    let report = analyze_path_with_options(
                        Path::new(path.trim()),
                        max_depth.unwrap_or(4),
                        measure_allocation,
                        Some(progress),
                    )?;
                    Ok(serde_json::to_value(report)?)
                }
                ScanRequest::DuplicateFiles {
                    path,
                    min_size_bytes,
                } => {
                    let report = find_duplicate_files_with_progress(
                        Path::new(path.trim()),
                        min_size_bytes.unwrap_or(512 * 1024),
                        progress,
                    )?;
                    Ok(serde_json::to_value(report)?)
                }
                ScanRequest::CleanupRules { scope } => {
                    let started = Instant::now();
                    let observation = dism_core::cleanup_history::Observation::start();
                    let sys = SystemInfo::collect();
                    let rules = app.catalog.read().unwrap().scoped_rules(scope).into_owned();
                    let inventory = (scope == CleanupScope::Apps)
                        .then(|| scan_application_inventory(progress)).transpose()?;
                    let results = scan_all_with_progress(&rules, &sys, progress)?;
                    // The trend sample and the scan result share one cancellation boundary.
                    progress.begin_commit()?;
                    if observation.finish(&rules, &results.items).is_err() {
                        eprintln!("Could not save cleanup trend sample.");
                    }
                    // Only a complete scan may replace the dashboard / health report cache.
                    Ok(match scope {
                        CleanupScope::All => app.publish_cleanup_scan(results, started),
                        CleanupScope::Developer => serde_json::json!({
                            "items": results.items, "summary": results.summary
                        }),
                        CleanupScope::Apps => serde_json::json!({
                            "items": results.items, "summary": results.summary, "inventory": inventory
                        }),
                    })
                }
                ScanRequest::RecycleReview {
                    path,
                    is_dir,
                    scan_started_at,
                } => {
                    let review = review_recycle_path_with_progress(
                        &path,
                        is_dir,
                        scan_started_at.parse()?,
                        progress,
                    )?;
                    Ok(serde_json::to_value(review)?)
                }
                ScanRequest::RecyclePath(target) => {
                    let _operation = app.begin_cleanup_mutation()?;
                    let item = recycle_reviewed_path_with_progress(&target, progress)?;
                    Ok(serde_json::json!({ "item": item, "system": SystemInfo::collect() }))
                }
            })?;
            Ok(serde_json::json!({ "id": id }))
        }
        (&Method::Get, "/api/scans/status") => {
            let id = parse_query_param(query, "id")
                .ok_or_else(|| anyhow::anyhow!("Missing ?id= parameter"))?
                .parse()?;
            state.scan_jobs.status(id)
        }
        (&Method::Post, "/api/scans/cancel") => {
            let payload: CancelScanReq = read_json_body(req)?;
            state.scan_jobs.cancel(payload.id)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        _ => unknown_endpoint(path),
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum MaintenanceRequest {
    Feature { name: String, enabled: bool },
    SystemTask { task_id: String },
    Rescue { action_id: String },
}

#[derive(Deserialize)]
struct StartMaintenanceRequest {
    #[serde(flatten)]
    request: MaintenanceRequest,
    #[serde(default)]
    request_id: String,
    #[serde(default)]
    title: String,
}

impl StartMaintenanceRequest {
    fn label(&self) -> Result<JobLabel> {
        // Old clients send only the operation. Display metadata never controls
        // which operation runs, nor does it authorize queries or cancellation.
        let request_id = if self.request_id.is_empty() {
            crate::request_security::new_session_token()?
        } else {
            anyhow::ensure!(
                self.request_id.len() <= 64,
                "Invalid maintenance request ID"
            );
            self.request_id.clone()
        };
        let title = if self.title.trim().is_empty() {
            match &self.request {
                MaintenanceRequest::Feature { name, .. } => name,
                MaintenanceRequest::SystemTask { task_id } => task_id,
                MaintenanceRequest::Rescue { action_id } => action_id,
            }
        } else {
            self.title.trim()
        };
        Ok(JobLabel {
            request_id,
            title: title
                .chars()
                .filter(|c| !c.is_control())
                .take(160)
                .collect(),
        })
    }
}

pub(super) fn run_maintenance(
    state: &AppState,
    request: MaintenanceRequest,
    progress: &MaintenanceProgress,
) -> Result<serde_json::Value> {
    let _lease = CleanupLease::try_acquire()?;
    {
        let mut operation = state.try_cleanup()?;
        state.invalidate_cleanup(&mut operation);
        operation.maintenance_active = true;
    }
    let _guard = MaintenanceGuard(state);
    match request {
        MaintenanceRequest::Feature { name, enabled } => {
            let outcome = set_feature_enabled_with_progress(&name, enabled, progress)?;
            Ok(serde_json::json!({ "outcome": outcome, "features": list_optional_features() }))
        }
        MaintenanceRequest::SystemTask { task_id } => {
            let outcome = run_system_task_with_progress(task_id.trim(), progress)?;
            Ok(serde_json::json!({ "outcome": outcome, "system": SystemInfo::collect() }))
        }
        MaintenanceRequest::Rescue { action_id } => Ok(serde_json::to_value(
            run_rescue_action_with_progress(&action_id, progress)?,
        )?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn system_space_has_no_targets_or_maintenance_flags() {
        assert!(matches!(
            serde_json::from_value::<ScanRequest>(json!({"kind":"system_space"})),
            Ok(ScanRequest::SystemSpace(_))
        ));
        for extra in [
            json!({"path":r"C:\other"}),
            json!({"package_hints":[]}),
            json!({"execute":true}),
            json!({"args":["/StartComponentCleanup"]}),
        ] {
            let mut req = extra;
            req["kind"] = json!("system_space");
            assert!(serde_json::from_value::<ScanRequest>(req).is_err());
        }
    }

    #[test]
    fn app_space_only_scans_the_builtin_inventory() {
        assert!(matches!(
            serde_json::from_value::<ScanRequest>(json!({"kind":"app_space"})),
            Ok(ScanRequest::AppSpace(_))
        ));
        assert!(serde_json::from_value::<ScanRequest>(
            json!({"kind":"app_space","package_hints":["OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0"]})
        )
        .is_ok());
        for payload in [
            json!({"kind":"app_space","path":r"C:\other"}),
            json!({"kind":"app_space","package_hints":"bad"}),
            json!({"kind":"app_space","execute":true}),
        ] {
            assert!(serde_json::from_value::<ScanRequest>(payload).is_err());
        }
    }

    #[test]
    fn maintenance_labels_are_optional_and_do_not_change_the_request() {
        let legacy: StartMaintenanceRequest = serde_json::from_value(json!({
            "kind": "system_task", "task_id": "component_cleanup"
        }))
        .unwrap();
        let label = legacy.label().unwrap();
        assert_eq!(label.title, "component_cleanup");
        assert!(!label.request_id.is_empty());
        let payload: StartMaintenanceRequest = serde_json::from_value(json!({
            "kind": "feature", "name": "NetFx3", "enabled": true,
            "title": ".NET 3.5", "request_id": "abc"
        }))
        .unwrap();
        assert_eq!(payload.label().unwrap().title, ".NET 3.5");
        assert_eq!(payload.label().unwrap().request_id, "abc");
        assert!(
            matches!(payload.request, MaintenanceRequest::Feature { name, enabled: true } if name == "NetFx3")
        );
    }
}
