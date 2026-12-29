//! Protect unique user data even when an older catalog or another rule
//! overlaps the dedicated Codex and Claude locations.
use super::{Action, CleanupRule, TargetKey};
use crate::catalog::ARCHIVE_RULE_ID;

const CODEX_TEMP_ID: &str = "clean-088";

pub(super) fn is_sensitive(rule: &CleanupRule) -> bool {
    matches!(rule.id.as_str(), CODEX_TEMP_ID | ARCHIVE_RULE_ID)
}

pub(super) fn valid_rule(rule: &CleanupRule) -> bool {
    if !is_sensitive(rule) {
        return true;
    }
    let [scan] = rule.scans.as_slice() else {
        return false;
    };
    scan.actions.iter().all(|action| {
        let Action::General {
            root_path,
            flags,
            queries,
            min_age_days,
            ..
        } = action
        else {
            return false;
        };
        if flags != "File" {
            return false;
        }
        if rule.id == ARCHIVE_RULE_ID {
            return rule.level == 1
                && queries.as_slice() == ["*.jsonl"]
                && matches!(
                    root_path.as_str(),
                    r"%USERPROFILE%\.codex\archived_sessions"
                        | r"%USERPROFILE%\.claude\transcripts"
                );
        }
        rule.level == 2
            && matches!(min_age_days, Some(7..))
            && match root_path.as_str() {
                r"%USERPROFILE%\.codex" => queries.as_slice() == ["*.tmp-*"],
                r"%USERPROFILE%\.codex\.tmp"
                | r"%USERPROFILE%\.codex\tmp"
                | r"%USERPROFILE%\.codex\cache" => queries.is_empty(),
                _ => false,
            }
    })
}

// TargetKey already normalizes separators and ASCII case. Check both the
// discovered name and the canonical name again during review and execution.
pub(super) fn allows(key: &TargetKey, archive_rule: bool) -> bool {
    let TargetKey::File(path) = key else {
        return !archive_rule;
    };
    if !path.contains(r"\.codex\") && !path.contains(r"\.claude\") {
        return !archive_rule;
    }
    if path.contains(r"\.claude\file-history\") || path.ends_with(r"\.claude\file-history") {
        return false;
    }
    let archive = [r"\.codex\archived_sessions", r"\.claude\transcripts"]
        .into_iter()
        .find_map(|root| {
            path.match_indices(root)
                .map(|(index, _)| &path[index + root.len()..])
                .find(|rest| rest.is_empty() || rest.starts_with('\\'))
        });
    if path.contains(r"\.codex\") || archive.is_some() {
        let name = path.rsplit('\\').next().unwrap_or_default();
        if name.split('.').any(|ext| matches!(ext, "bak" | "backup")) {
            return false;
        }
    }
    match archive {
        Some(rest) => {
            archive_rule
                && rest.strip_prefix('\\').is_some_and(|leaf| {
                    leaf.len() > ".jsonl".len() && leaf.ends_with(".jsonl") && !leaf.contains('\\')
                })
        }
        None => !archive_rule,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn archives_and_backups_are_never_ordinary_cleanup_targets() {
        let key = |name: &str| TargetKey::file(&Path::new(r"C:\test").join(name));
        for name in [
            r".Codex\config.TOML.BAK",
            r".codex\tmp\file.backup",
            r".codex\cache\key.bak.1",
            r".codex\archived_sessions\session.bak.jsonl",
            r".codex\archived_sessions\sub\keep.jsonl",
            r".claude\file-history\restore.jsonl",
            r".claude\transcripts\session.txt",
            r".codex\archived_sessions-old\.codex\archived_sessions\session.txt",
        ] {
            assert!(!allows(&key(name), false), "{name}");
            assert!(!allows(&key(name), true), "{name}");
        }
        for name in [
            r".CODEX\archived_sessions\demo.JSONL",
            r".claude\transcripts\demo.jsonl",
        ] {
            assert!(!allows(&key(name), false));
            assert!(allows(&key(name), true));
        }
        assert!(allows(&key(r"test\other.bak"), false));
        assert!(!allows(&key(r"other\demo.jsonl"), true));
    }

    #[test]
    fn legacy_actions_cannot_broaden_archive_or_temp_scans() {
        let mut tested = 0;
        for mut rule in crate::catalog::parse_embedded_catalog()
            .unwrap()
            .cleanup_rules
            .into_iter()
            .filter(is_sensitive)
        {
            assert!(valid_rule(&rule));
            if let Action::General { queries, .. } = &mut rule.scans[0].actions[0] {
                queries.push("*.bak".into());
            }
            assert!(!valid_rule(&rule));
            tested += 1;
        }
        assert_eq!(tested, 2);
    }
}
