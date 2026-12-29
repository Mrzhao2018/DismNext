use super::Request;
use super::{read_json_body, unknown_endpoint};
use crate::scan_jobs::ScanLane;
use crate::state::AppState;
use anyhow::Result;
use dism_core::disk_history::{advise_path, DiskHistory};
use dism_core::diskmap::{
    analyze_path_with_options, find_duplicate_files, find_orphaned_app_dirs, get_presets,
};
use dism_core::duplicate_recycle::{recycle_duplicates, DuplicateRecycleTarget};
use dism_core::lockcheck::{find_locking_processes, terminate_locking_process};
use dism_core::path_recycle::{recycle_reviewed_path, review_recycle_path, RecycleTarget};
use dism_core::SystemInfo;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tiny_http::Method;

#[derive(Deserialize)]
struct ComparisonReq {
    before_id: String,
    after_id: String,
}

#[derive(Deserialize)]
struct TrendReq {
    root_id: String,
    path: String,
}

#[derive(Deserialize)]
struct HistoryReq {
    id: String,
}

#[derive(Deserialize)]
struct DiskAnalyzeReq {
    path: String,
    max_depth: Option<usize>,
    #[serde(default)]
    measure_allocation: bool,
}

#[derive(Deserialize)]
struct PathReq {
    path: String,
}

#[derive(Deserialize)]
struct TerminatePidReq {
    path: String,
    pid: u32,
    process_start_time: String,
}

#[derive(Deserialize)]
struct DuplicatesReq {
    path: String,
    min_size_bytes: Option<u64>,
}

#[derive(Deserialize)]
struct RecycleDuplicatesReq {
    keeper: DuplicateRecycleTarget,
    candidates: Vec<DuplicateRecycleTarget>,
}

#[derive(Deserialize)]
struct RecycleReviewReq {
    path: PathBuf,
    is_dir: bool,
    scan_started_at: String,
}

pub(super) fn handle(req: &mut Request, path: &str, state: &AppState) -> Result<serde_json::Value> {
    match (req.method(), path) {
        (&Method::Get, "/api/diskmap/history") => {
            Ok(serde_json::json!({ "items": DiskHistory::user_default().list()? }))
        }
        (&Method::Post, "/api/diskmap/history/compare") => {
            let payload: ComparisonReq = read_json_body(req)?;
            let rules = state.catalog.read().unwrap().cleanup_rules.clone();
            let diff = DiskHistory::user_default().compare(
                &payload.before_id,
                &payload.after_id,
                &rules,
                &SystemInfo::collect(),
            )?;
            Ok(serde_json::to_value(diff)?)
        }
        (&Method::Post, "/api/diskmap/history/trend") => {
            let payload: TrendReq = read_json_body(req)?;
            let points = DiskHistory::user_default().trend(&payload.root_id, &payload.path)?;
            Ok(serde_json::json!({ "points": points }))
        }
        (&Method::Post, "/api/diskmap/history/delete") => {
            let payload: HistoryReq = read_json_body(req)?;
            DiskHistory::user_default().delete(&payload.id)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        (&Method::Get, "/api/diskmap/presets") => {
            let presets = get_presets(&SystemInfo::collect());
            Ok(serde_json::json!({ "presets": presets }))
        }
        (&Method::Post, "/api/diskmap/advice") => {
            let payload: PathReq = read_json_body(req)?;
            let rules = state.catalog.read().unwrap().cleanup_rules.clone();
            let advice = advise_path(&payload.path, &rules, &SystemInfo::collect());
            Ok(serde_json::to_value(advice)?)
        }
        (&Method::Post, "/api/diskmap/analyze") => {
            let payload: DiskAnalyzeReq = read_json_body(req)?;
            let report = state.scan_jobs.run_inline(ScanLane::DiskAnalysis, || {
                analyze_path_with_options(
                    Path::new(payload.path.trim()),
                    payload.max_depth.unwrap_or(4),
                    payload.measure_allocation,
                    None,
                )
            })?;
            Ok(serde_json::to_value(report)?)
        }
        (&Method::Post, "/api/diskmap/reveal") => {
            let payload: PathReq = read_json_body(req)?;
            let target = Path::new(payload.path.trim());
            dism_core::win_util::reveal_in_explorer(target)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        (&Method::Post, "/api/diskmap/recycle") => {
            let payload: RecycleTarget = read_json_body(req)?;
            let item = state.scan_jobs.run_inline(ScanLane::Recycle, || {
                let _operation = state.begin_cleanup_mutation()?;
                Ok(recycle_reviewed_path(&payload))
            })?;
            Ok(serde_json::json!({
                "item": item,
                "system": SystemInfo::collect(),
            }))
        }
        (&Method::Post, "/api/diskmap/recycle/review") => {
            let payload: RecycleReviewReq = read_json_body(req)?;
            let cutoff = payload.scan_started_at.parse()?;
            let review = state.scan_jobs.run_inline(ScanLane::Recycle, || {
                Ok(review_recycle_path(&payload.path, payload.is_dir, cutoff))
            })?;
            Ok(serde_json::to_value(review)?)
        }
        (&Method::Post, "/api/diskmap/recycle-duplicates") => {
            let payload: RecycleDuplicatesReq = read_json_body(req)?;
            let items = state.scan_jobs.run_inline(ScanLane::Recycle, || {
                let _operation = state.begin_cleanup_mutation()?;
                Ok(recycle_duplicates(&payload.keeper, &payload.candidates))
            })?;
            Ok(serde_json::json!({ "items": items, "system": SystemInfo::collect() }))
        }
        (&Method::Post, "/api/diskmap/duplicates") => {
            let payload: DuplicatesReq = read_json_body(req)?;
            let report = state.scan_jobs.run_inline(ScanLane::Duplicates, || {
                find_duplicate_files(
                    Path::new(payload.path.trim()),
                    payload.min_size_bytes.unwrap_or(512 * 1024),
                )
            })?;
            Ok(serde_json::to_value(report)?)
        }
        (&Method::Get, "/api/diskmap/orphans") => {
            let orphans = find_orphaned_app_dirs();
            Ok(serde_json::json!({ "orphans": orphans }))
        }
        (&Method::Post, "/api/lockcheck/inspect") => {
            let payload: PathReq = read_json_body(req)?;
            let processes = find_locking_processes(Path::new(payload.path.trim()));
            Ok(serde_json::json!({ "processes": processes }))
        }
        (&Method::Post, "/api/lockcheck/terminate") => {
            let payload: TerminatePidReq = read_json_body(req)?;
            let message = terminate_locking_process(
                Path::new(payload.path.trim()),
                payload.pid,
                payload.process_start_time.parse()?,
            )?;
            Ok(serde_json::json!({ "ok": true, "message": message }))
        }
        _ => unknown_endpoint(path),
    }
}
