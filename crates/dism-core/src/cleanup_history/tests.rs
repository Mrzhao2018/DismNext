use super::*;
use chrono::Duration;
use serde_json::json;

fn system() -> SystemInfo {
    let mut sys = SystemInfo::collect();
    sys.is_admin = false;
    sys.system_disk = DiskStats {
        root: "C:\\".into(),
        total_bytes: 1000,
        free_bytes: 400,
        used_bytes: 600,
    };
    sys
}

fn report(id: &str) -> CleanupExecutionReport {
    serde_json::from_value(json!({
        "dry_run":false, "total_deleted_bytes":9, "total_deleted_files":1, "total_skipped_files":5,
        "outcomes":[{
            "id":id, "name":{"zh":"private-name","en":"private-label"},
            "dry_run":false, "deleted_bytes":9, "deleted_files":1,
            "skipped_locked_files":1, "skipped_protected_files":1,
            "failed_files":1, "errors":[r"C:\private-folder\secret.txt"],
            "review":{"directories":1, "skipped_changed":2, "skipped_missing":1}
        }]
    }))
    .unwrap()
}

fn cache() -> CleanupRule {
    parse_embedded_catalog()
        .unwrap()
        .cleanup_rules
        .into_iter()
        .find(|r| r.group.zh.contains("缓存"))
        .unwrap()
}

fn entry(id: &str, at: Time) -> Record {
    let sys = system();
    Estimate(vec![(Some(id.to_owned()), 25)])
        .receipt(&report(id), &sys.system_disk, &sys, at)
        .unwrap()
}

#[test]
fn disk_measurements_distinguish_empty_missing_and_negative() {
    let mut after = system().system_disk;
    let before = after.clone();
    assert_eq!(change(&before, &after).unwrap().delta_bytes, 0);
    after.free_bytes = 330;
    assert_eq!(change(&before, &after).unwrap().delta_bytes, -70);
    after.free_bytes = 500;
    assert_eq!(change(&before, &after).unwrap().delta_bytes, 100);
    after.root = "D:\\".into();
    assert!(change(&before, &after).is_none());
    after.root = before.root.clone();
    after.total_bytes = 0;
    assert!(change(&before, &after).is_none());
}

#[test]
fn preview_estimate_is_separate_and_custom_text_never_survives() {
    let sys = system();
    let mut rule = cache();
    assert_eq!(recognized(&rule), Some(rule.id.as_str()));
    rule.name.en = "private-text".into();
    assert!(recognized(&rule).is_none());
    rule.id = "private-id".into();
    let report = report(&rule.id);
    let mut preview = report.outcomes.clone();
    preview[0].deleted_bytes = 78;
    let receipt = Estimate::capture(&[rule], &preview)
        .receipt(&report, &sys.system_disk, &sys, now())
        .unwrap();
    assert_eq!((receipt.estimated_bytes, receipt.deleted_bytes), (78, 9));
    let row = &receipt.rules[0];
    assert!(row.id.is_none());
    assert_eq!(
        (row.skipped_files, row.failed_files, row.directories),
        (5, 1, 1)
    );
    let mut state = State::default();
    state.push(receipt);
    let raw = serde_json::to_string(&state).unwrap();
    let api = serde_json::to_string(&state.view().unwrap()).unwrap();
    assert!(!raw.contains("private") && !api.contains("private"));
    assert!(api.contains("Custom or external rule"));
}

#[test]
fn no_simulation_or_empty_plan_but_skips_and_directory_only_are_recorded() {
    let sys = system();
    let save = |r: &CleanupExecutionReport| {
        Estimate(vec![(None, 12)]).receipt(r, &sys.system_disk, &sys, now())
    };
    let mut r = report("example");
    r.dry_run = true;
    assert!(save(&r).is_none());
    r.dry_run = false;
    r.total_deleted_files = 0;
    r.total_deleted_bytes = 0;
    r.total_skipped_files = 0;
    let row = &mut r.outcomes[0];
    row.deleted_files = 0;
    row.deleted_bytes = 0;
    row.skipped_locked_files = 0;
    row.skipped_protected_files = 0;
    row.failed_files = 0;
    row.review = None;
    assert!(save(&r).is_none());
    r.outcomes[0].review = Some(crate::cleaner::CleanupReviewCounts {
        directories: 1,
        ..Default::default()
    });
    assert!(save(&r).is_some());
    r.outcomes[0].review = None;
    r.outcomes[0].skipped_locked_files = 1;
    assert!(save(&r).is_some());
    r.outcomes.clear();
    assert!(save(&r).is_none());
}

#[test]
fn growth_requires_two_completed_scans_since_same_privilege_cleanup() {
    let mut sys = system();
    let id = cache().id;
    let start = now() - Duration::minutes(10);
    let time = |n| start + Duration::seconds(n);
    let values = |n| {
        HashMap::from([(
            id.as_str(),
            Measurement {
                matched_bytes: n,
                cleanable_bytes: n,
            },
        )])
    };
    let mut state = State::default();
    state.push(entry(&id, start));
    state.sample(&sys, time(-1), time(1), &values(200));
    sys.is_admin = true;
    state.sample(&sys, time(2), time(3), &values(300));
    sys.is_admin = false;
    state.sample(&sys, time(4), time(6), &values(21));
    state.sample(&sys, time(5), time(7), &values(700));
    assert!(state.clone().view().unwrap().growth.is_empty());
    state.sample(&sys, time(7), time(8), &values(59));
    let history = state.clone().view().unwrap();
    assert_eq!(history.growth.len(), 1);
    assert_eq!(history.growth[0]["baseline_bytes"], 21);
    assert_eq!(history.growth[0]["latest_bytes"], 59);
    assert!(history.records[0]["rules"][0].get("baseline").is_none());
    state.push(entry(&id, time(9)));
    state.records.remove(0);
    state.sample(&sys, time(10), time(11), &values(12));
    state.sample(&sys, time(12), time(13), &values(532));
    assert!(state.records[0].rules[0].baseline.is_none());
    assert!(state.view().unwrap().growth.is_empty());
}

#[test]
fn old_receipts_do_not_reopen_when_deleting_the_newest_legacy_record() {
    let sys = system();
    let id = "clean-095";
    let start = now() - Duration::minutes(3);
    let mut state = State {
        records: vec![entry(id, start + Duration::seconds(1)), entry(id, start)],
        ..State::default()
    };
    let latest = state.records[0].id.clone();
    state.remove(&latest).unwrap();
    let mut state: State = serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap();
    let values = HashMap::from([(
        id,
        Measurement {
            matched_bytes: 20,
            cleanable_bytes: 20,
        },
    )]);
    let at = start + Duration::seconds(2);
    state.sample(&sys, at, at, &values);
    assert!(state.records[0].rules[0].baseline.is_none());
    let history = state.view().unwrap();
    assert!(history.records[0]["rules"][0]
        .get("observation_closed")
        .is_none());
}

#[test]
fn age_rule_rebaselines_old_points_and_measures_all_matching_bytes() {
    let sys = system();
    let id = "clean-095";
    let start = now() - Duration::minutes(5);
    let time = |n| start + Duration::seconds(n);
    let mut record = entry(id, start);
    record.rules[0].baseline = Some(Point {
        at: time(1),
        bytes: 0,
        cleanable_bytes: None,
    });
    record.rules[0].latest = Some(Point {
        at: time(2),
        bytes: 100,
        cleanable_bytes: None,
    });
    let mut state = State::default();
    state.push(record);
    let mut state: State = serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap();
    let history = state.clone().view().unwrap();
    assert!(history.growth.is_empty());
    assert_eq!(history.records.len(), 1);
    let values = |matched_bytes, cleanable_bytes| {
        HashMap::from([(
            id,
            Measurement {
                matched_bytes,
                cleanable_bytes,
            },
        )])
    };
    state.sample(&sys, time(3), time(4), &values(100, 0));
    state.sample(&sys, time(5), time(6), &HashMap::new());
    assert!(state.clone().view().unwrap().growth.is_empty());
    state.sample(&sys, time(7), time(8), &values(100, 100));
    let history = state.clone().view().unwrap();
    let growth = &history.growth[0];
    assert_eq!(growth["baseline_bytes"], 100);
    assert_eq!(growth["latest_bytes"], 100);
    assert_eq!(growth["baseline_cleanable_bytes"], 0);
    assert_eq!(growth["latest_cleanable_bytes"], 100);
    state.sample(&sys, time(9), time(10), &values(135, 100));
    let growth = &state.view().unwrap().growth[0];
    assert_eq!(growth["latest_bytes"], 135);
    assert_eq!(growth["latest_cleanable_bytes"], 100);
}

#[test]
fn recording_can_be_paused_resumed_deleted_and_cleared() -> Result<()> {
    let sys = system();
    let r = report("custom");
    let save = || Estimate(vec![(None, 12)]).save(&r, &sys.system_disk, &sys);
    assert_eq!(save(), Some(true));
    let first = read()?.records[0]["id"].as_str().unwrap().to_owned();
    assert!(!set_enabled(false)?.enabled);
    let previous = store::read()?;
    assert_eq!(save(), None);
    Observation::start().finish(&[], &[])?;
    assert_eq!(
        serde_json::to_vec(&previous)?,
        serde_json::to_vec(&store::read()?)?
    );
    let stale = Observation(now() - Duration::minutes(1));
    set_enabled(true)?;
    stale.finish(&[], &[])?;
    assert!(store::read()?.samples.is_empty());
    assert_eq!(save(), Some(true));
    assert_eq!(delete(&first)?.records.len(), 1);
    assert!(delete(&first).is_err() && delete("../").is_err());
    set_enabled(false)?;
    let cleared = clear()?;
    assert!(!cleared.enabled && cleared.records.is_empty() && cleared.samples.is_empty());
    Ok(())
}

#[test]
fn late_writers_cannot_restore_cleared_records_or_replace_a_newer_sample() {
    let sys = system();
    let at = Time::parse_from_rfc3339("2026-03-02T10:00:00+08:00").unwrap();
    let mut state = State {
        resumed_at: Some(at),
        ..State::default()
    };
    assert_eq!(
        state.push(entry("clean-001", at - Duration::seconds(1))),
        None
    );
    state.sample(&sys, at, at + Duration::seconds(1), &HashMap::new());
    state.sample(&sys, at, at, &HashMap::new());
    assert_eq!(state.samples[0].recorded_at, at + Duration::seconds(1));
}

#[test]
fn bounded_newest_first_with_daily_samples() {
    let sys = system();
    let mut state = State::default();
    let today = now();
    for days in (0..110).rev() {
        let at = today - Duration::days(days);
        state.push(entry("clean-001", at));
        state.sample(&sys, at, at, &HashMap::new());
        state.sample(&sys, at, at, &HashMap::new());
    }
    state.validate().unwrap();
    assert_eq!(state.records.len(), 100);
    assert_eq!(state.records[0].recorded_at, today);
    assert_eq!(state.samples.len(), 30);
    assert_eq!(state.samples[29].recorded_at, today - Duration::days(29));
}
