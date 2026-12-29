use anyhow::{anyhow, Result};
use dism_core::maintenance::{MaintenanceCancelled, MaintenanceProgress};
use dism_core::scan_progress::{ScanCancelled, ScanProgress};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};

const MAX_FINISHED_JOBS: usize = 8;

#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub(crate) enum ScanLane {
    #[default]
    Default,
    DiskAnalysis,
    Duplicates,
    CleanupRules,
    AppSpace,
    SystemSpace,
    DeveloperComponents,
    WindowsApps,
    Recycle,
}

#[derive(Debug)]
pub struct ScanBusy(pub(crate) &'static str);

impl std::fmt::Display for ScanBusy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Another {} is already running", self.0)
    }
}

impl std::error::Error for ScanBusy {}

pub trait JobProgress: Default + Send + Sync + 'static {
    const KIND: &'static str;
    fn cancel(&self);
    fn is_cancelled(&self) -> bool;
    fn describe(&self) -> Value;
    fn result_cancelled(&self, result: &Result<Value>) -> bool;
}

impl JobProgress for ScanProgress {
    const KIND: &'static str = "scan";
    fn cancel(&self) {
        self.cancel();
    }
    fn is_cancelled(&self) -> bool {
        self.is_cancelled()
    }
    fn describe(&self) -> Value {
        json!(self.snapshot())
    }
    fn result_cancelled(&self, result: &Result<Value>) -> bool {
        self.is_cancelled()
            || result
                .as_ref()
                .is_err_and(|error| error.is::<ScanCancelled>())
    }
}

impl JobProgress for MaintenanceProgress {
    const KIND: &'static str = "maintenance task";
    fn cancel(&self) {
        self.cancel();
    }
    fn is_cancelled(&self) -> bool {
        self.is_cancelled()
    }
    fn describe(&self) -> Value {
        json!(self.snapshot())
    }
    fn result_cancelled(&self, result: &Result<Value>) -> bool {
        result
            .as_ref()
            .is_err_and(|error| error.is::<MaintenanceCancelled>())
    }
}

#[derive(Default)]
pub struct ScanJobs<P: JobProgress = ScanProgress> {
    state: Mutex<JobState<P>>,
}

#[derive(Default)]
struct JobState<P> {
    sequence: u64,
    active: HashMap<ScanLane, Arc<Job<P>>>,
    finished: VecDeque<(JobInfo, Arc<Finished>)>,
}

#[derive(Clone, Default, Serialize)]
pub struct JobLabel {
    pub request_id: String,
    pub title: String,
}

#[derive(Clone, Serialize)]
struct JobInfo {
    id: u64,
    #[serde(flatten)]
    label: JobLabel,
}

struct Job<P> {
    info: JobInfo,
    observable: bool,
    progress: P,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Finished {
    Completed { result: Value },
    Cancelled,
    Failed { error: String },
}

struct Reservation<P: JobProgress> {
    jobs: Arc<ScanJobs<P>>,
    job: Arc<Job<P>>,
    lane: ScanLane,
}

impl<P: JobProgress> Reservation<P> {
    fn finish(&self, result: Result<Value>) {
        let mut state = self.jobs.state.lock().unwrap();
        let outcome = if self.job.progress.result_cancelled(&result) {
            Finished::Cancelled
        } else {
            match result {
                Ok(result) => Finished::Completed { result },
                Err(err) => Finished::Failed {
                    error: err.to_string(),
                },
            }
        };
        state
            .finished
            .push_back((self.job.info.clone(), Arc::new(outcome)));
        if state.finished.len() > MAX_FINISHED_JOBS {
            state.finished.pop_front();
        }
        state.active.remove(&self.lane);
    }
}

impl<P: JobProgress> Drop for Reservation<P> {
    fn drop(&mut self) {
        let mut state = self.jobs.state.lock().unwrap();
        if state
            .active
            .get(&self.lane)
            .is_some_and(|job| Arc::ptr_eq(job, &self.job))
        {
            state.active.remove(&self.lane);
        }
    }
}

impl<P: JobProgress> ScanJobs<P> {
    pub fn is_active(&self) -> bool {
        !self.state.lock().unwrap().active.is_empty()
    }

    fn reserve(
        self: &Arc<Self>,
        lane: ScanLane,
        label: Option<JobLabel>,
    ) -> Result<Reservation<P>> {
        let mut state = self.state.lock().unwrap();
        if state.active.contains_key(&lane) {
            return Err(ScanBusy(P::KIND).into());
        }
        state.sequence += 1;
        let job = Arc::new(Job {
            observable: label.is_some(),
            info: JobInfo {
                id: state.sequence,
                label: label.unwrap_or_default(),
            },
            progress: P::default(),
        });
        state.active.insert(lane, Arc::clone(&job));
        Ok(Reservation {
            jobs: Arc::clone(self),
            job,
            lane,
        })
    }

    pub fn run_inline<T>(
        self: &Arc<Self>,
        lane: ScanLane,
        task: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let _reservation = self.reserve(lane, None)?;
        task()
    }

    pub fn run_inline_with_progress<T>(
        self: &Arc<Self>,
        task: impl FnOnce(&P) -> Result<T>,
    ) -> Result<T> {
        let reservation = self.reserve(ScanLane::Default, None)?;
        task(&reservation.job.progress)
    }

    pub fn start(
        self: &Arc<Self>,
        lane: ScanLane,
        task: impl FnOnce(&P) -> Result<Value> + Send + 'static,
    ) -> Result<u64> {
        self.start_named(lane, JobLabel::default(), task)
    }

    pub fn start_named(
        self: &Arc<Self>,
        lane: ScanLane,
        label: JobLabel,
        task: impl FnOnce(&P) -> Result<Value> + Send + 'static,
    ) -> Result<u64> {
        let reservation = self.reserve(lane, Some(label))?;
        let id = reservation.job.info.id;
        std::thread::Builder::new()
            .name(format!("{}-{id}", P::KIND))
            .spawn(move || {
                let result = catch_unwind(AssertUnwindSafe(|| task(&reservation.job.progress)))
                    .unwrap_or_else(|_| Err(anyhow!("{} worker stopped unexpectedly", P::KIND)));
                reservation.finish(result);
            })?;
        Ok(id)
    }

    pub fn status(&self, id: u64) -> Result<Value> {
        let state = self.state.lock().unwrap();
        if let Some(job) = state
            .active
            .values()
            .find(|job| job.observable && job.info.id == id)
        {
            let phase = if job.progress.is_cancelled() {
                "cancelling"
            } else {
                "running"
            };
            return Ok(json!({ "state": phase, "progress": job.progress.describe() }));
        }
        let finished = state
            .finished
            .iter()
            .find(|(info, _)| info.id == id)
            .map(|(_, outcome)| Arc::clone(outcome))
            .ok_or_else(|| anyhow!("{} {id} is no longer available", P::KIND))?;
        drop(state);
        Ok(serde_json::to_value(&*finished)?)
    }

    pub fn cancel(&self, id: u64) -> Result<()> {
        let state = self.state.lock().unwrap();
        if let Some(job) = state
            .active
            .values()
            .find(|job| job.observable && job.info.id == id)
        {
            job.progress.cancel();
        } else if !state.finished.iter().any(|(info, _)| info.id == id) {
            return Err(anyhow!("{} {id} is no longer available", P::KIND));
        }
        Ok(())
    }
}

impl ScanJobs<MaintenanceProgress> {
    // Capture active and recently finished identities under one lock. A job can
    // finish during a page reload, before the new page has learned its numeric ID.
    pub fn maintenance_jobs(&self) -> Value {
        let state = self.state.lock().unwrap();
        let active = state
            .active
            .get(&ScanLane::Default)
            .filter(|job| job.observable)
            .map(|job| &job.info);
        let recent: Vec<_> = state.finished.iter().rev().map(|(info, _)| info).collect();
        json!({ "active": active, "recent": recent })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn wait_for_state<P: JobProgress>(jobs: &ScanJobs<P>, id: u64, expected: &str) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let status = jobs.status(id).unwrap();
            if status["state"] == expected {
                return status;
            }
            assert!(
                Instant::now() < deadline,
                "Expected {expected}, got {status}"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn reconnect_finds_the_same_maintenance_job_even_if_it_finishes_during_reload() {
        let jobs = Arc::new(ScanJobs::<MaintenanceProgress>::default());
        let idle = json!({ "active": null, "recent": [] });
        assert_eq!(jobs.maintenance_jobs(), idle);
        jobs.run_inline_with_progress(|_| {
            assert_eq!(jobs.maintenance_jobs(), idle);
            Ok(())
        })
        .unwrap();

        let (release, wait) = mpsc::channel();
        let label = JobLabel {
            request_id: "one".into(),
            title: "DISM 检查".into(),
        };
        let id = jobs
            .start_named(ScanLane::Default, label, move |progress| {
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                assert!(progress.is_cancelled());
                Err(MaintenanceCancelled.into())
            })
            .unwrap();
        let info = json!({ "id": id, "request_id": "one", "title": "DISM 检查" });
        let discovered = jobs.maintenance_jobs();
        assert_eq!(discovered["active"], info);
        assert_eq!(discovered["recent"], json!([]));
        let found = discovered["active"]["id"].as_u64().unwrap();
        assert_eq!(jobs.status(found).unwrap()["state"], "running");
        jobs.cancel(found).unwrap();
        assert_eq!(jobs.status(found).unwrap()["state"], "cancelling");
        assert_eq!(jobs.maintenance_jobs()["active"], info);
        release.send(()).unwrap();
        wait_for_state(&jobs, found, "cancelled");
        assert_eq!(
            jobs.maintenance_jobs(),
            json!({ "active": null, "recent": [info] })
        );
    }

    #[test]
    fn cleanup_scan_cannot_be_cancelled_after_history_commit_begins() {
        let jobs = Arc::new(ScanJobs::<ScanProgress>::default());
        for cancel_first in [true, false] {
            let scan = jobs
                .reserve(ScanLane::CleanupRules, Some(JobLabel::default()))
                .unwrap();
            let id = scan.job.info.id;
            if cancel_first {
                jobs.cancel(id).unwrap();
            }
            let result = scan.job.progress.begin_commit().map(|()| {
                jobs.cancel(id).unwrap();
                let status = jobs.status(id).unwrap();
                assert_eq!(status["state"], "running");
                assert_eq!(status["progress"]["can_cancel"], false);
                json!("published")
            });
            assert_eq!(result.is_err(), cancel_first);
            scan.finish(result);
            let expected = if cancel_first {
                json!({ "state": "cancelled" })
            } else {
                json!({ "state": "completed", "result": "published" })
            };
            assert_eq!(jobs.status(id).unwrap(), expected);
        }
    }

    #[test]
    fn cancellation_releases_the_shared_slot_only_after_the_worker_stops() {
        let jobs = Arc::new(ScanJobs::<ScanProgress>::default());
        let (started, working) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let id = jobs
            .start(ScanLane::CleanupRules, move |progress| {
                started.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                assert!(progress.is_cancelled());
                Ok(json!({ "partial": true }))
            })
            .unwrap();

        working.recv_timeout(Duration::from_secs(5)).unwrap();
        let running = jobs.status(id).unwrap();
        assert_eq!(running["state"], "running");
        assert_eq!(running["progress"]["processed_files"], 0);
        assert!(jobs
            .run_inline(ScanLane::CleanupRules, || Ok(()))
            .unwrap_err()
            .is::<ScanBusy>());
        let independent = jobs
            .start(ScanLane::DiskAnalysis, |_| Ok(json!("disk")))
            .unwrap();
        assert_eq!(
            wait_for_state(&jobs, independent, "completed")["result"],
            "disk"
        );
        jobs.cancel(id).unwrap();
        assert_eq!(jobs.status(id).unwrap()["state"], "cancelling");
        assert!(jobs
            .start(ScanLane::CleanupRules, |_| Ok(json!(null)))
            .unwrap_err()
            .is::<ScanBusy>());
        release.send(()).unwrap();
        assert_eq!(
            wait_for_state(&jobs, id, "cancelled"),
            json!({ "state": "cancelled" })
        );

        let next = jobs
            .start(ScanLane::CleanupRules, |_| Ok(json!({ "complete": true })))
            .unwrap();
        jobs.cancel(id).unwrap();
        assert_eq!(
            wait_for_state(&jobs, next, "completed")["result"],
            json!({ "complete": true })
        );
    }
}
