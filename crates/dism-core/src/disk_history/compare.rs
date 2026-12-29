use super::{DiskChange, DiskComparison, StoredScan};
use crate::catalog::{Action, CleanupRule, CleanupScan, Condition};
use crate::evaluator::{eval_condition, expand_env_vars, wildcard_match_ci};
use crate::sysinfo::SystemInfo;
use std::cmp::{Ordering, Reverse};
use std::collections::{HashMap, HashSet};

const LIMIT: usize = 300;

pub(super) fn key(path: &str) -> String {
    if path.contains('/') {
        path.replace('/', "\\").to_lowercase()
    } else {
        path.to_lowercase()
    }
}

// Windows file creation times use 100 ns intervals since 1601-01-01 UTC.
fn file_time(recorded_at: &str) -> Option<u64> {
    let time = chrono::DateTime::parse_from_rfc3339(recorded_at).ok()?;
    let seconds = u64::try_from(time.timestamp() + 11_644_473_600).ok()?;
    seconds
        .checked_mul(10_000_000)?
        .checked_add(u64::from(time.timestamp_subsec_nanos() / 100))
}

fn rank(a: &DiskChange, b: &DiskChange) -> Ordering {
    let size = |row: &DiskChange| {
        row.after_bytes
            .unwrap_or_default()
            .abs_diff(row.before_bytes.unwrap_or_default())
    };
    size(b).cmp(&size(a)).then_with(|| a.path.cmp(&b.path))
}

// Rank a bounded working set. A full-drive comparison may have millions of
// changing paths, but only a few hundred are shown or need matching rules.
#[derive(Default)]
struct TopChanges {
    count: usize,
    rows: Vec<DiskChange>,
}

impl TopChanges {
    fn push(
        &mut self,
        path: String,
        before_bytes: Option<u64>,
        after_bytes: Option<u64>,
        created_since: bool,
    ) {
        self.count += 1;
        self.rows.push(DiskChange {
            path,
            before_bytes,
            after_bytes,
            rule_id: None,
            created_since,
        });
        if self.rows.len() == 2 * LIMIT {
            self.rows.select_nth_unstable_by(LIMIT, rank);
            self.rows.truncate(LIMIT);
        }
    }

    fn finish(mut self) -> Vec<DiskChange> {
        self.rows.sort_unstable_by(rank);
        self.rows.truncate(LIMIT);
        self.rows
    }
}

pub(super) fn compare(
    before: StoredScan,
    after: StoredScan,
    rules: &[CleanupRule],
    sys: &SystemInfo,
) -> DiskComparison {
    let mut previous: HashMap<_, _> = before
        .directories
        .into_iter()
        .map(|(path, bytes)| (key(&path), (path, bytes)))
        .collect();
    let mut growth = TopChanges::default();
    let mut shrinkage = TopChanges::default();
    for (path, bytes) in after.directories {
        let old = previous.remove(&key(&path)).map(|(_, bytes)| bytes);
        match bytes.cmp(&old.unwrap_or_default()) {
            Ordering::Greater => growth.push(path, old, Some(bytes), false),
            Ordering::Less => shrinkage.push(path, old, Some(bytes), false),
            Ordering::Equal => {}
        }
    }
    for (path, bytes) in previous.into_values() {
        if bytes > 0 {
            shrinkage.push(path, Some(bytes), None, false);
        }
    }
    let directory_changes = growth.count + shrinkage.count;
    let mut directories = growth.finish();
    directories.extend(shrinkage.finish());
    attach_rules(&mut directories, &after.item.root_path, rules, sys);

    // Both indexes contain every path above the size threshold. A different
    // creation time at the same path does not make that path newly listed.
    let known: HashSet<_> = before
        .large_files
        .into_iter()
        .map(|(path, _, _)| key(&path))
        .collect();
    let mut large = TopChanges::default();
    let interval = file_time(&before.item.recorded_at).zip(file_time(&after.item.recorded_at));
    for (path, bytes, created) in after.large_files {
        if !known.contains(&key(&path)) {
            let created_since =
                interval.is_some_and(|(start, end)| start < created && created <= end);
            large.push(path, None, Some(bytes), created_since);
        }
    }

    DiskComparison {
        before: before.item,
        after: after.item,
        directories,
        directory_changes,
        large_file_changes: large.count,
        large_files: large.finish(),
    }
}

// Applicability normally uses literal existence checks. A wildcard existence
// check or inline expression could trigger another directory walk. If an
// earlier scan needs one, do not guess which later scan would be selected.
fn can_check(condition: &Condition) -> bool {
    match condition {
        Condition::And { children } | Condition::Or { children } | Condition::Not { children } => {
            children.iter().all(can_check)
        }
        Condition::FileExist { file_path, .. } | Condition::FileVersion { file_path, .. } => {
            !expand_env_vars(file_path, None).contains(['*', '?', '%'])
        }
        _ => true,
    }
}

fn selected_scan<'a>(rule: &'a CleanupRule, sys: &SystemInfo) -> Option<&'a CleanupScan> {
    for scan in &rule.scans {
        if !can_check(&scan.applicable) {
            return None;
        }
        if eval_condition(&scan.applicable, sys) {
            return Some(scan);
        }
    }
    None
}

struct RulePath<'a> {
    id: &'a str,
    parts: Vec<String>,
    anchor: usize,
    excluded: &'a [String],
    exact_folder: bool,
}

fn matches(pattern: &str, text: &str) -> bool {
    if pattern.contains(['?', '*']) {
        wildcard_match_ci(pattern, text)
    } else {
        pattern.eq_ignore_ascii_case(text)
    }
}

impl RulePath<'_> {
    fn covers(&self, path: &[&str]) -> bool {
        if self.parts.len() > path.len()
            || !self
                .parts
                .iter()
                .zip(path)
                .all(|(pattern, part)| matches(pattern, part))
        {
            return false;
        }
        if self.exact_folder && path.len() != self.anchor {
            return false;
        }
        self.excluded.iter().all(|pattern| {
            (self.anchor..path.len()).all(|i| {
                !matches(pattern, path[i])
                    && (!pattern.contains(['\\', '*', '?'])
                        || !matches(pattern, &path[self.anchor..=i].join("\\")))
            })
        })
    }
}

fn parts(path: &str) -> Vec<String> {
    path.split(['\\', '/'])
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn specific_folder(root: &[String]) -> bool {
    root.len() >= 2
        && root.iter().all(|p| !p.contains(['*', '?']))
        && !(root.len() == 3 && root[1] == "users")
        && !matches!(
            root.last().unwrap().as_str(),
            "users"
                | "windows"
                | "program files"
                | "program files (x86)"
                | "programdata"
                | "appdata"
                | "local"
                | "roaming"
        )
}

fn rule_paths<'a>(rules: &'a [CleanupRule], sys: &SystemInfo, drive: &str) -> Vec<RulePath<'a>> {
    let fixed = sys
        .fixed_drives
        .iter()
        .any(|d| d.trim_end_matches('\\').eq_ignore_ascii_case(drive));
    let mut paths = Vec::new();
    for rule in rules {
        let Some(scan) = selected_scan(rule, sys) else {
            continue;
        };
        for action in &scan.actions {
            let (root, queries, excluded, versioned) = match action {
                Action::DeveloperCache { tool } => {
                    for root in crate::cleaner::developer::roots(*tool) {
                        let target = parts(&root.to_string_lossy());
                        if target.len() > 1 && target[0] == drive {
                            paths.push(RulePath {
                                id: &rule.id,
                                anchor: target.len(),
                                parts: target,
                                excluded: &[],
                                exact_folder: false,
                            });
                        }
                    }
                    continue;
                }
                Action::General {
                    root_path,
                    queries,
                    excluded,
                    directory_markers,
                    id,
                    ..
                } => {
                    if !directory_markers.is_empty()
                        || excluded
                            .iter()
                            .any(|e| e.contains(['%', '/']) || e.contains("?Get"))
                        || id
                            .as_ref()
                            .and_then(|id| scan.named_applicables.get(id))
                            .is_some_and(|cond| !can_check(cond) || !eval_condition(cond, sys))
                    {
                        continue;
                    }
                    (root_path, queries.as_slice(), excluded.as_slice(), false)
                }
                Action::VersionedDirectory { root_path, .. } => (root_path, &[][..], &[][..], true),
                _ => continue,
            };
            // Only expand environment variables. No registry/INI lookups,
            // version probing or directory enumeration to infer a root.
            let expanded = expand_env_vars(root, None);
            if expanded.contains('%') || expanded.contains("?Get") {
                continue;
            }
            let root = parts(&expanded);
            if !root
                .first()
                .is_some_and(|d| d == drive || (fixed && d == "*"))
            {
                continue;
            }
            let mut add = |query: &str, exact_folder: bool| {
                let mut target = root.clone();
                target.extend(parts(query));
                if target.len() < 2 || target.iter().any(|part| part == "." || part == "..") {
                    return;
                }
                paths.push(RulePath {
                    id: &rule.id,
                    parts: target,
                    anchor: root.len(),
                    excluded,
                    exact_folder,
                });
            };
            if queries.is_empty() {
                // Linking a browser's installation folder is useful. Identifying
                // obsolete versions inside it requires an actual cleanup preview.
                add("", versioned);
            } else {
                // A broad action root, e.g. the system drive or user profile,
                // only relates to the selected subpaths, never all descendants.
                for query in queries {
                    add(query, false);
                }
                // A custom "*.tmp" filter can help review this folder. It says
                // nothing about arbitrary descendants or individual files.
                if rule.source == "custom"
                    && specific_folder(&root)
                    && queries
                        .iter()
                        .any(|q| !q.contains(['\\', '/']) && q.contains(['*', '?']))
                {
                    add("", true);
                }
            }
        }
    }
    // Prefer a deeper and more literal rule, keeping catalog order on ties.
    paths.sort_by_key(|p| {
        Reverse((
            p.parts.len(),
            p.parts.iter().filter(|s| !s.contains(['*', '?'])).count(),
        ))
    });
    paths
}

fn matched_id<'a>(paths: &[RulePath<'a>], path: &str) -> Option<&'a str> {
    let parts: Vec<_> = path.split('\\').collect();
    paths.iter().find(|p| p.covers(&parts)).map(|p| p.id)
}

pub(super) fn related_rule<'a>(
    path: &str,
    rules: &'a [CleanupRule],
    sys: &SystemInfo,
) -> Option<&'a CleanupRule> {
    let path = key(path);
    let drive = path.get(..2).filter(|s| s.ends_with(':'))?;
    let paths = rule_paths(rules, sys, drive);
    let id = matched_id(&paths, &path)?;
    rules.iter().find(|r| r.id == id)
}

fn attach_rules(rows: &mut [DiskChange], root: &str, rules: &[CleanupRule], sys: &SystemInfo) {
    if rules.is_empty() || !rows.iter().any(|r| r.after_bytes.is_some_and(|v| v > 0)) {
        return;
    }
    let base = key(root);
    let base = base
        .strip_prefix(r"\\?\")
        .unwrap_or(&base)
        .trim_end_matches('\\');
    let Some(drive) = base.get(..2).filter(|s| s.ends_with(':')) else {
        return;
    };
    let paths = rule_paths(rules, sys, drive);
    for row in rows
        .iter_mut()
        .filter(|r| r.after_bytes.is_some_and(|v| v > 0))
    {
        let path = format!(r"{base}\{}", key(&row.path));
        row.rule_id = matched_id(&paths, &path).map(str::to_owned);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::LocalizedText;
    use crate::disk_history::DiskHistoryItem;

    fn scan(dirs: &[(&str, u64)]) -> StoredScan {
        StoredScan {
            item: DiskHistoryItem {
                root_path: r"Q:\Users".into(),
                ..Default::default()
            },
            directories: dirs.iter().map(|(p, n)| (p.to_string(), *n)).collect(),
            ..Default::default()
        }
    }

    fn rule(id: &str, root: &str) -> CleanupRule {
        let label = LocalizedText {
            zh: id.to_owned(),
            en: id.to_owned(),
        };
        CleanupRule {
            id: id.to_owned(),
            name: label.clone(),
            group: label.clone(),
            description: label,
            warning: None,
            level: 2,
            work: None,
            source: "test".into(),
            scans: vec![CleanupScan {
                work: 1,
                scan_type: None,
                name_override: None,
                description_override: None,
                warning_override: None,
                applicable: Condition::True,
                named_applicables: HashMap::new(),
                actions: vec![Action::General {
                    root_path: root.into(),
                    flags: "File".into(),
                    id: None,
                    queries: Vec::new(),
                    excluded: Vec::new(),
                    min_age_days: None,
                    directory_markers: Vec::new(),
                }],
                rescan: false,
                restart: None,
            }],
        }
    }

    #[test]
    fn compares_full_paths_and_distinguishes_zero_from_absence() {
        let mut old = scan(&[
            (r"A\cache", 20),
            (r"B\cache", 99),
            ("emptied", 5),
            ("gone", 12),
            ("tiny", 0),
        ]);
        let new = scan(&[
            ("a/Cache", 30),
            (r"b\cache", 99),
            ("emptied", 0),
            ("new", u64::MAX),
            ("tiny", 1),
            ("blank", 0),
        ]);
        old.item.unreadable = 3;
        let report = compare(old, new, &[], &SystemInfo::collect());
        assert_eq!(report.before.unreadable, 3);
        assert_eq!(report.directory_changes, 5);
        let changes: Vec<_> = report
            .directories
            .iter()
            .map(|row| (row.path.as_str(), row.before_bytes, row.after_bytes))
            .collect();
        assert_eq!(
            changes,
            [
                ("new", None, Some(u64::MAX)),
                ("a/Cache", Some(20), Some(30)),
                ("tiny", Some(0), Some(1)),
                ("gone", Some(12), None),
                ("emptied", Some(5), Some(0)),
            ]
        );
    }

    #[test]
    fn only_marks_newly_listed_files_created_during_the_interval() {
        let mut old = scan(&[]);
        let mut new = scan(&[]);
        old.item.recorded_at = "1970-01-01T08:00:00+08:00".into();
        new.item.recorded_at = "1970-01-01T00:00:01Z".into();
        let epoch = 116_444_736_000_000_000;
        let size = 100 * 1024 * 1024;
        new.large_files = vec![
            ("earlier".into(), size, epoch),
            ("during".into(), size + 1, epoch + 10_000_000),
            ("future".into(), size + 2, epoch + 10_000_001),
        ];
        let report = compare(old, new, &[], &SystemInfo::collect());
        assert_eq!(report.large_file_changes, 3);
        let created: Vec<_> = report
            .large_files
            .iter()
            .filter(|r| r.created_since)
            .map(|r| r.path.as_str())
            .collect();
        assert_eq!(created, ["during"]);
    }

    #[test]
    fn ranks_all_rows_before_capping_each_direction_and_new_large_paths() {
        let mut old = scan(&[]);
        let mut new = scan(&[]);
        let threshold = 100 * 1024 * 1024;
        old.large_files
            .push((r"a\existing.bin".into(), threshold, 100));
        new.large_files
            .push(("A/Existing.BIN".into(), u64::MAX, 200));
        for n in 1..=720 {
            old.directories.push((format!("shrank-{n}"), n));
            new.directories.push((format!("grew-{n}"), n));
            new.large_files
                .push((format!("large-{n}"), threshold + n, n));
        }
        let report = compare(old, new, &[], &SystemInfo::collect());
        assert_eq!(report.directory_changes, 1440);
        assert_eq!(report.directories.len(), 600);
        assert_eq!(report.directories[0].path, "grew-720");
        assert_eq!(report.directories[299].path, "grew-421");
        assert_eq!(report.directories[300].path, "shrank-720");
        assert_eq!(report.directories[599].path, "shrank-421");
        assert_eq!(report.large_file_changes, 720);
        assert_eq!(report.large_files.len(), 300);
        assert_eq!(report.large_files[0].path, "large-720");
        assert_eq!(report.large_files[299].path, "large-421");
        assert!(report
            .large_files
            .iter()
            .all(|row| row.before_bytes.is_none()));
    }

    #[test]
    fn links_only_targeted_folders_in_the_selected_scan() {
        let mut sys = SystemInfo::collect();
        sys.fixed_drives = vec![r"Q:\".into()];
        let mut selected = rule("specific", r"q:\USERS\Me\App\Cache");
        let mut inactive = rule("unused", r"Q:\Users\*\other").scans.remove(0);
        inactive.applicable = Condition::False;
        selected.scans.insert(0, inactive);
        let mut broad = rule("pattern", r"*\Users\*\App\Cache");
        if let Action::General { excluded, .. } = &mut broad.scans[0].actions[0] {
            excluded.push("keep".into());
        }
        let old = scan(&[(r"Me\App\Cache\gone", 90)]);
        let new = scan(&[
            (r"Me\App\Cache\data", 6),
            (r"Another\App\Cache", 5),
            (r"Another\App\Cache\keep\file", 4),
            (r"Me\App\CacheExtra", 3),
            (r"Me\extra\App\Cache", 2),
            (r"Me\other", 1),
        ]);
        let report = compare(old, new, &[broad, selected], &sys);
        let links: Vec<_> = report
            .directories
            .iter()
            .map(|d| d.rule_id.as_deref())
            .collect();
        assert_eq!(
            links,
            [
                Some("specific"),
                Some("pattern"),
                None,
                None,
                None,
                None,
                None
            ]
        );
    }

    #[test]
    fn selected_path_advice_matches_specific_rules_and_honors_exclusions_and_protection() {
        use crate::disk_history::{advise_path, DiskAdvice};
        let mut sys = SystemInfo::collect();
        sys.fixed_drives.push(r"Q:\".into());
        let mut cache = rule("cache", r"Q:\Example\Cache");
        if let Action::General { excluded, .. } = &mut cache.scans[0].actions[0] {
            excluded.push("keep".into());
        }
        let windows = crate::win_util::windows_dir_or_default();
        let rules = [cache, rule("system", &windows.to_string_lossy())];
        assert!(matches!(
            advise_path(r"\\?\Q:\Example\CACHE\a.bin", &rules, &sys),
            DiskAdvice::Rule { id, .. } if id == "cache"
        ));
        for path in [r"Q:\Example\Cache\keep\b.bin", r"Q:\Example\Cache-old"] {
            assert!(matches!(
                advise_path(path, &rules, &sys),
                DiskAdvice::Unknown
            ));
        }
        let installer = windows.join(r"Installer\example.msi");
        assert!(matches!(
            advise_path(&installer.to_string_lossy(), &rules, &sys),
            DiskAdvice::Installer
        ));
    }

    #[test]
    fn a_custom_filename_filter_links_only_its_specific_folder() {
        let mut custom = rule("temp", r"Q:\Users\Me\Work");
        custom.source = "custom".into();
        if let Action::General { queries, .. } = &mut custom.scans[0].actions[0] {
            queries.push("*.tmp".into());
        }
        let mut profile = custom.clone();
        profile.id = "profile".into();
        if let Action::General { root_path, .. } = &mut profile.scans[0].actions[0] {
            *root_path = r"Q:\Users\Me".into();
        }
        let new = scan(&[("Me", 10), (r"Me\Work", 9), (r"Me\Work\Project", 8)]);
        let report = compare(scan(&[]), new, &[custom, profile], &SystemInfo::collect());
        let links: Vec<_> = report
            .directories
            .iter()
            .map(|d| d.rule_id.as_deref())
            .collect();
        assert_eq!(links, [None, Some("temp"), None]);
    }

    #[test]
    fn avoids_broad_roots_unresolved_scans_and_unverified_version_targets() {
        let mut known = rule("downloads", r"Q:\Users");
        if let Action::General { queries, .. } = &mut known.scans[0].actions[0] {
            queries.push(r"*\Downloads\Cache".into());
        }
        let mut unknown = rule("unknown", r"Q:\Users\Me");
        unknown.scans[0].applicable = Condition::FileExist {
            file_path: r"Q:\Users\*\special".into(),
            wow64: None,
        };
        let mut versions = rule("browser", "");
        versions.scans[0].actions[0] = Action::VersionedDirectory {
            root_path: r"Q:\Users\Me\Browser".into(),
            version_file: "browser.exe".into(),
        };
        let new = scan(&[
            (r"Me\Downloads\Cache", 4),
            (r"Me\Downloads\Personal", 3),
            (r"Me\Browser", 2),
            (r"Me\Browser\1.2.3.4", 1),
        ]);
        let report = compare(
            scan(&[]),
            new,
            &[unknown, known, versions],
            &SystemInfo::collect(),
        );
        let links: Vec<_> = report
            .directories
            .iter()
            .map(|d| d.rule_id.as_deref())
            .collect();
        assert_eq!(links, [Some("downloads"), None, Some("browser"), None]);
    }
}
