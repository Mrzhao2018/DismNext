//! Per-account cleanup receipts. The persisted schema deliberately excludes
//! paths, raw errors, rule text and caller-defined identifiers.
use crate::catalog::{parse_embedded_catalog, Action, CleanupRule, LocalizedText};
use crate::cleaner::{
    CleanupActionTotals, CleanupExecutionReport, CleanupScanResult, RuleCleanOutcome,
};
use crate::sysinfo::{DiskStats, SystemInfo};
use anyhow::{ensure, Result};
use chrono::{DateTime, FixedOffset, Local};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicU32, Ordering},
    OnceLock,
};

mod store;
pub use store::HistoryDamage;
#[cfg(test)]
mod tests;

type Time = DateTime<FixedOffset>;
const KEEP: usize = 100;
const DAYS: i64 = 30;
fn now() -> Time {
    Local::now().fixed_offset()
}

fn new_id(at: Time) -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!(
        "{:016x}{:08x}{:08x}",
        at.timestamp_nanos_opt().unwrap_or_default(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

struct KnownRule {
    name: LocalizedText,
    cache: bool,
    legacy_comparable: bool,
    encoded: serde_json::Value,
}

fn known() -> &'static HashMap<String, KnownRule> {
    static INDEX: OnceLock<HashMap<String, KnownRule>> = OnceLock::new();
    INDEX.get_or_init(|| {
        let Ok(catalog) = parse_embedded_catalog() else {
            return HashMap::new();
        };
        catalog
            .cleanup_rules
            .into_iter()
            .filter_map(|rule| {
                let encoded = serde_json::to_value(&rule).ok()?;
                let cache = rule.group.zh.contains("缓存");
                // v2.10.0 sampled only eligible files. The Codex rule also
                // changed its scope to exclude backups in v2.10.1.
                let legacy_comparable = rule.id != "clean-088"
                    && !rule
                        .scans
                        .iter()
                        .flat_map(|scan| &scan.actions)
                        .any(|action| {
                            matches!(
                                action,
                                Action::DeveloperCache { .. }
                                    | Action::General {
                                        min_age_days: Some(_),
                                        ..
                                    }
                            )
                        });
                Some((
                    rule.id,
                    KnownRule {
                        name: rule.name,
                        cache,
                        legacy_comparable,
                        encoded,
                    },
                ))
            })
            .collect()
    })
}

// A custom catalog can reuse a built-in ID. Never persist the caller's
// identifier or attribute its results to an unrelated built-in rule.
fn recognized(rule: &CleanupRule) -> Option<&'static str> {
    let (id, base) = known().get_key_value(&rule.id)?;
    (serde_json::to_value(rule).ok()? == base.encoded).then_some(id.as_str())
}
fn display_name(id: Option<&str>) -> LocalizedText {
    id.and_then(|id| known().get(id))
        .map(|r| r.name.clone())
        .unwrap_or_else(|| LocalizedText {
            zh: "自定义或外部规则".into(),
            en: "Custom or external rule".into(),
        })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Point {
    at: Time,
    bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cleanable_bytes: Option<u64>,
}

impl Point {
    fn comparable(&self, id: &str) -> bool {
        known()
            .get(id)
            .is_some_and(|r| r.cache && (self.cleanable_bytes.is_some() || r.legacy_comparable))
    }
}

#[derive(Clone, Copy)]
struct Measurement {
    matched_bytes: u64,
    cleanable_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    id: Option<String>,
    estimated_bytes: u64,
    deleted_bytes: u64,
    deleted_files: usize,
    #[serde(default)]
    directories: usize,
    skipped_files: usize,
    failed_files: usize,
    actions: CleanupActionTotals,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    baseline: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    latest: Option<Point>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    observation_closed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DiskChange {
    root: String,
    before_bytes: u64,
    after_bytes: u64,
    delta_bytes: i64,
}
fn valid_drive(root: &str) -> bool {
    root.len() == 3 && root.as_bytes()[0].is_ascii_alphabetic() && root.ends_with(":\\")
}
fn valid_disk(d: &DiskStats) -> bool {
    valid_drive(&d.root)
        && d.total_bytes > 0
        && d.free_bytes <= d.total_bytes
        && d.free_bytes <= i64::MAX as u64
}
fn change(before: &DiskStats, after: &DiskStats) -> Option<DiskChange> {
    (valid_disk(before)
        && valid_disk(after)
        && before.total_bytes == after.total_bytes
        && before.root.eq_ignore_ascii_case(&after.root))
    .then(|| DiskChange {
        root: after.root.to_ascii_uppercase(),
        before_bytes: before.free_bytes,
        after_bytes: after.free_bytes,
        delta_bytes: after.free_bytes as i64 - before.free_bytes as i64,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    recorded_at: Time,
    is_admin: bool,
    estimated_bytes: u64,
    deleted_bytes: u64,
    deleted_files: usize,
    skipped_files: usize,
    failed_files: usize,
    rules: Vec<Rule>,
    disk: Option<DiskChange>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    recorded_at: Time,
    root: String,
    free_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    enabled: bool,
    records: Vec<Record>,
    samples: Vec<Sample>,
    #[serde(default)]
    resumed_at: Option<Time>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            enabled: true,
            records: Vec::new(),
            samples: Vec::new(),
            resumed_at: None,
        }
    }
}

#[derive(Serialize)]
pub struct History {
    enabled: bool,
    records: Vec<serde_json::Value>,
    samples: Vec<Sample>,
    growth: Vec<serde_json::Value>,
}

fn skipped(row: &RuleCleanOutcome) -> usize {
    row.skipped_locked_files
        + row.skipped_protected_files
        + row
            .review
            .as_ref()
            .map_or(0, |r| r.skipped_changed + r.skipped_missing)
}

#[derive(Default)]
pub(crate) struct Estimate(Vec<(Option<String>, u64)>);

impl Estimate {
    pub(crate) fn capture(rules: &[CleanupRule], preview: &[RuleCleanOutcome]) -> Self {
        let by_id: HashMap<_, _> = rules.iter().map(|r| (r.id.as_str(), r)).collect();
        Self(
            preview
                .iter()
                .map(|outcome| {
                    let id = by_id
                        .get(outcome.id.as_str())
                        .and_then(|rule| recognized(rule))
                        .map(str::to_owned);
                    (id, outcome.deleted_bytes)
                })
                .collect(),
        )
    }

    fn receipt(
        self,
        report: &CleanupExecutionReport,
        before: &DiskStats,
        after: &SystemInfo,
        at: Time,
    ) -> Option<Record> {
        if report.dry_run
            || report.outcomes.len() != self.0.len()
            || !report.outcomes.iter().any(|row| {
                row.deleted_files > 0
                    || row.failed_files > 0
                    || skipped(row) > 0
                    || row.review.as_ref().is_some_and(|r| r.directories > 0)
            })
        {
            return None;
        }
        let rules: Vec<_> = self
            .0
            .into_iter()
            .zip(&report.outcomes)
            .map(|((id, estimated_bytes), row)| Rule {
                id,
                estimated_bytes,
                deleted_bytes: row.deleted_bytes,
                deleted_files: row.deleted_files,
                directories: row.review.as_ref().map_or(0, |r| r.directories),
                skipped_files: skipped(row),
                failed_files: row.failed_files,
                actions: row.actions.clone(),
                baseline: None,
                latest: None,
                observation_closed: false,
            })
            .collect();
        Some(Record {
            id: new_id(at),
            recorded_at: at,
            is_admin: after.is_admin,
            estimated_bytes: rules.iter().map(|r| r.estimated_bytes).sum(),
            deleted_bytes: report.total_deleted_bytes,
            deleted_files: report.total_deleted_files,
            skipped_files: report.total_skipped_files,
            failed_files: rules.iter().map(|r| r.failed_files).sum(),
            rules,
            disk: change(before, &after.system_disk),
        })
    }

    pub(crate) fn save(
        self,
        report: &CleanupExecutionReport,
        before: &DiskStats,
        after: &SystemInfo,
    ) -> Option<bool> {
        let record = self.receipt(report, before, after, now())?;
        // A storage error must never retry or undo a completed operation.
        store::update(|state| Ok(state.push(record))).unwrap_or(Some(false))
    }
}

impl State {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.records.len() <= KEEP && self.samples.len() <= DAYS as usize,
            "Too many history entries"
        );
        let mut ids = HashSet::new();
        for r in &self.records {
            ensure!(
                valid_id(&r.id) && ids.insert(&r.id),
                "Invalid cleanup record ID"
            );
            if let Some(d) = &r.disk {
                ensure!(
                    valid_drive(&d.root)
                        && i128::from(d.after_bytes) - i128::from(d.before_bytes)
                            == i128::from(d.delta_bytes),
                    "Invalid change"
                );
            }
            for row in &r.rules {
                if let Some(id) = &row.id {
                    ensure!(
                        id.strip_prefix("clean-")
                            .is_some_and(|n| n.len() == 3 && n.bytes().all(|c| c.is_ascii_digit())),
                        "Invalid rule identifier"
                    );
                }
                if let Some(point) = &row.latest {
                    ensure!(
                        row.baseline.as_ref().is_some_and(|b| b.at < point.at),
                        "Invalid observations"
                    );
                }
            }
        }
        ensure!(
            self.samples.iter().all(|p| valid_drive(&p.root)),
            "Invalid disk"
        );
        Ok(())
    }

    fn push(&mut self, record: Record) -> Option<bool> {
        if !self.enabled || self.resumed_at.is_some_and(|t| record.recorded_at < t) {
            return None;
        }
        Self::close_earlier_periods(&record, &mut self.records);
        self.records.insert(0, record);
        self.records.truncate(KEEP);
        Some(true)
    }

    fn close_earlier_periods(record: &Record, earlier: &mut [Record]) {
        let reset: HashSet<_> = record
            .rules
            .iter()
            .filter(|r| r.deleted_files > 0)
            .filter_map(|r| r.id.as_deref())
            .collect();
        for old in earlier.iter_mut().filter(|r| r.is_admin == record.is_admin) {
            for rule in &mut old.rules {
                if rule.id.as_deref().is_some_and(|id| reset.contains(id)) {
                    rule.baseline = None;
                    rule.latest = None;
                    rule.observation_closed = true;
                }
            }
        }
    }

    fn remove(&mut self, id: &str) -> Result<()> {
        let Some(index) = self.records.iter().position(|record| record.id == id) else {
            anyhow::bail!("Cleanup record not found");
        };
        let removed = self.records.remove(index);
        // Old v2.10.0 histories cleared baselines without marking the
        // observation period as closed. Close them before the key disappears.
        Self::close_earlier_periods(&removed, &mut self.records[index..]);
        Ok(())
    }

    fn sample(
        &mut self,
        sys: &SystemInfo,
        started: Time,
        at: Time,
        values: &HashMap<&str, Measurement>,
    ) {
        if !self.enabled || started > at || self.resumed_at.is_some_and(|t| started < t) {
            return;
        }
        let disk = &sys.system_disk;
        if valid_disk(disk)
            && !self
                .samples
                .iter()
                .any(|p| p.recorded_at.date_naive() == at.date_naive() && p.recorded_at > at)
        {
            self.samples.retain(|s| {
                s.recorded_at.date_naive() != at.date_naive()
                    && (at.date_naive() - s.recorded_at.date_naive()).num_days() < DAYS
            });
            self.samples.insert(
                0,
                Sample {
                    recorded_at: at,
                    root: disk.root.to_ascii_uppercase(),
                    free_bytes: disk.free_bytes,
                },
            );
            self.samples.truncate(DAYS as usize);
        }
        let mut seen = HashSet::new();
        for record in self
            .records
            .iter_mut()
            .filter(|r| r.is_admin == sys.is_admin)
        {
            for rule in &mut record.rules {
                let Some(id) = rule.id.as_deref() else {
                    continue;
                };
                if rule.deleted_files == 0
                    || !seen.insert(id)
                    || rule.observation_closed
                    || started < record.recorded_at
                    || self.resumed_at.is_some_and(|t| record.recorded_at < t)
                {
                    continue;
                }
                let Some(value) = values.get(id) else {
                    continue;
                };
                let point = Point {
                    at,
                    bytes: value.matched_bytes,
                    cleanable_bytes: Some(value.cleanable_bytes),
                };
                if rule.baseline.as_ref().is_some_and(|b| !b.comparable(id)) {
                    rule.baseline = None;
                    rule.latest = None;
                }
                if let Some(prev) = rule.latest.as_ref().or(rule.baseline.as_ref()) {
                    if prev.at < at && prev.at <= started {
                        rule.latest = Some(point)
                    }
                } else {
                    rule.baseline = Some(point);
                }
            }
        }
    }

    fn view(self) -> Result<History> {
        let Self {
            enabled,
            records,
            mut samples,
            ..
        } = self;
        let mut growth = Vec::new();
        let mut rows = Vec::with_capacity(records.len());
        let today = now().date_naive();
        samples.retain(|s| (today - s.recorded_at.date_naive()).num_days() < DAYS);
        for mut rec in records {
            if let Some(d) = &rec.disk {
                if (today - rec.recorded_at.date_naive()).num_days() < DAYS {
                    samples.push(Sample {
                        recorded_at: rec.recorded_at,
                        root: d.root.clone(),
                        free_bytes: d.after_bytes,
                    });
                }
            }
            let mut names = Vec::with_capacity(rec.rules.len());
            for row in &mut rec.rules {
                let name = display_name(row.id.as_deref());
                let ended = std::mem::take(&mut row.observation_closed);
                if let (Some(id), Some(b), Some(last)) =
                    (&row.id, row.baseline.take(), row.latest.take())
                {
                    if !ended && b.comparable(id) && last.comparable(id) {
                        growth.push(serde_json::json!({
                            "id": id, "name": name, "is_admin": rec.is_admin,
                            "cleaned_at": rec.recorded_at, "baseline_at": b.at, "baseline_bytes": b.bytes,
                            "latest_at": last.at, "latest_bytes": last.bytes,
                            "baseline_cleanable_bytes": b.cleanable_bytes.unwrap_or(b.bytes),
                            "latest_cleanable_bytes": last.cleanable_bytes.unwrap_or(last.bytes)
                        }));
                    }
                }
                names.push(name);
            }
            let mut data = serde_json::to_value(rec)?;
            for (i, name) in names.into_iter().enumerate() {
                data["rules"][i]["name"] = serde_json::to_value(name)?;
            }
            rows.push(data);
        }
        samples.sort_by_key(|s| s.recorded_at);
        Ok(History {
            enabled,
            records: rows,
            samples,
            growth,
        })
    }
}

pub fn read() -> Result<History> {
    store::read()?.view()
}
pub fn set_enabled(enabled: bool) -> Result<History> {
    store::update(|state| {
        if enabled && !state.enabled {
            state.resumed_at = Some(now());
        }
        state.enabled = enabled;
        state.clone().view()
    })
}
pub fn delete(id: &str) -> Result<History> {
    ensure!(valid_id(id), "Invalid cleanup record ID");
    store::update(|state| {
        state.remove(id)?;
        state.clone().view()
    })
}
pub fn clear() -> Result<History> {
    store::clear()?.view()
}

pub fn reset_damaged(fingerprint: &str) -> Result<History> {
    store::reset_damaged(fingerprint)?.view()
}

/// Only explicit, completed desktop rule scans contribute observations.
/// CLI scans, previews, report generation and simulations remain read-only.
pub struct Observation(Time);
impl Observation {
    pub fn start() -> Self {
        Self(now())
    }
    pub fn finish(self, rules: &[CleanupRule], items: &[CleanupScanResult]) -> Result<()> {
        let at = now();
        let sys = SystemInfo::collect();
        let indexes: HashMap<_, _> = rules.iter().map(|r| (r.id.as_str(), r)).collect();
        let values: HashMap<_, _> = items
            .iter()
            .filter(|r| {
                r.applicable
                    && !r.is_system_task
                    && r.skipped_protected_count == 0
                    && r.skipped_locked_count == 0
            })
            .filter_map(|r| {
                let id = recognized(indexes.get(r.id.as_str())?)?;
                let matched_bytes = r.matched_bytes?;
                known().get(id)?.cache.then_some((
                    id,
                    Measurement {
                        matched_bytes,
                        cleanable_bytes: r.cleanable_bytes,
                    },
                ))
            })
            .collect();
        store::update(|state| {
            state.sample(&sys, self.0, at, &values);
            Ok(())
        })
    }
}
