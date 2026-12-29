//! Recognize cache layouts without invoking package managers or walking projects.
//! Only individual files enter the ordinary cleanup review pipeline.
use super::{record_file_with_meta, CollectedFiles, TargetKey};
use crate::catalog::DeveloperCache;
use crate::diskmap::is_protected_recycle_target;
use crate::file_stamp::open_for_verification;
use crate::sysinfo::SystemInfo;
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, normalize_win_path, pin_directory,
    FILE_ATTRIBUTE_REPARSE_POINT,
};
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Storage::FileSystem::{FILE_LIST_DIRECTORY, FILE_SHARE_READ};

const PROJECT_MARKERS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "package.json",
    "Cargo.toml",
    "pyproject.toml",
    "setup.py",
    "pyvenv.cfg",
    "go.mod",
    "go.work",
];

fn project(path: &Path) -> bool {
    PROJECT_MARKERS
        .iter()
        .any(|name| match path.join(name).symlink_metadata() {
            Ok(_) => true,
            Err(error) => error.kind() != std::io::ErrorKind::NotFound,
        })
}

fn configured_path(value: OsString) -> Option<PathBuf> {
    let text = value.to_str()?.replace('/', "\\");
    if !text
        .get(..3)
        .is_some_and(|prefix| prefix.ends_with(":\\") && prefix.as_bytes()[0].is_ascii_alphabetic())
        || text[3..].contains(['%', '$', '*', '?', ':', '"', '<', '>', '|', '\0'])
        || text[3..].split('\\').any(|part| {
            part.ends_with(['.', ' '])
                || matches!(
                    part.to_ascii_lowercase().as_str(),
                    ".git"
                        | ".hg"
                        | ".svn"
                        | "node_modules"
                        | ".pnpm"
                        | ".pnpm-store"
                        | ".venv"
                        | "venv"
                        | "site-packages"
                        | "target"
                )
        })
    {
        return None;
    }
    let path: PathBuf = Path::new(&text).components().collect();
    (path.file_name().is_some()
        && is_local_drive_path(&path)
        && !has_reparse_point_in_ancestors(&path, true))
    .then_some(path)
}

pub(crate) fn roots(tool: DeveloperCache) -> Vec<PathBuf> {
    roots_with(tool, |name| std::env::var_os(name))
}

fn roots_with(tool: DeveloperCache, get: impl Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    checked_roots(tool, get, &mut false)
}

fn checked_roots(
    tool: DeveloperCache,
    get: impl Fn(&str) -> Option<OsString>,
    partial: &mut bool,
) -> Vec<PathBuf> {
    use DeveloperCache::*;
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |base: PathBuf, suffix: &str, partial: &mut bool| {
        let root = if suffix.is_empty() {
            base.clone()
        } else {
            base.join(suffix)
        };
        if !seen.insert(normalize_win_path(&root)) {
            return;
        }
        if has_reparse_point_in_ancestors(&root, true) {
            *partial = true;
            return;
        }
        match root.symlink_metadata() {
            Ok(m)
                if m.is_dir()
                    && !is_protected_recycle_target(&root)
                    && (suffix.is_empty() || !project(&base))
                    && !project(&root) =>
            {
                found.push(root)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => *partial = true,
        }
    };
    let (variable, defaults, suffixes): (&str, &[(&str, &str)], &[&str]) = match tool {
        Npm => (
            "npm_config_cache",
            &[("LOCALAPPDATA", "npm-cache"), ("APPDATA", "npm-cache")],
            &["_cacache"],
        ),
        Pnpm => ("XDG_CACHE_HOME", &[("LOCALAPPDATA", "pnpm-cache")], &[""]),
        Cargo => (
            "CARGO_HOME",
            &[("USERPROFILE", ".cargo")],
            &[r"registry\cache"],
        ),
        PipHttp => (
            "PIP_CACHE_DIR",
            &[("LOCALAPPDATA", r"pip\Cache")],
            &["http-v2", "http"],
        ),
        PipWheels => (
            "PIP_CACHE_DIR",
            &[("LOCALAPPDATA", r"pip\Cache")],
            &["wheels"],
        ),
        Go => ("GOCACHE", &[("LOCALAPPDATA", "go-build")], &[""]),
    };
    if let Some(value) = get(variable) {
        // A malformed override must not silently redirect a cleanup to a default cache.
        if let Some(path) = configured_path(value).filter(|p| !is_protected_recycle_target(p)) {
            if tool == Pnpm {
                add(path, "pnpm", partial);
            } else {
                for suffix in suffixes {
                    add(path.clone(), suffix, partial);
                }
            }
        } else {
            *partial = true;
        }
    } else {
        for (name, folder) in defaults {
            if let Some(base) = get(name).and_then(configured_path) {
                for suffix in suffixes {
                    add(base.join(folder), suffix, partial);
                }
            } else {
                *partial = true;
            }
        }
    }
    found
}

fn hex(name: &str, length: usize) -> bool {
    name.len() == length && name.bytes().all(|b| b.is_ascii_hexdigit())
}

fn package(name: &str) -> bool {
    name.as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

fn archive(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".crate") else {
        return false;
    };
    stem.match_indices('-').any(|(split, _)| {
        let (name, version) = stem.split_at(split);
        let version = &version[1..];
        let core = version.split(['-', '+']).next().unwrap_or("");
        package(name)
            && !name.contains('.')
            && core.split('.').count() == 3
            && core
                .split('.')
                .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
            && version
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+'))
    })
}

fn wheel(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".whl") else {
        return false;
    };
    let fields: Vec<_> = stem.split('-').collect();
    matches!(fields.len(), 5 | 6)
        && fields[1].as_bytes().first().is_some_and(u8::is_ascii_digit)
        && fields.iter().all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'+' | b'!'))
        })
}

#[derive(Clone, Copy)]
enum Entry {
    Directory,
    File,
}

fn pnpm_entry(parents: &[&str], name: &str) -> Option<Entry> {
    if parents.is_empty() && matches!(name, "v11" | "v12") {
        return Some(Entry::Directory);
    }
    // JSONL belongs only to v11's two registry metadata trees.
    let (dirs, extension) = match parents {
        ["v11", rest @ ..] => (rest, ".jsonl"),
        ["v12", rest @ ..] => (rest, ".json"),
        _ => (parents, ".json"),
    };
    match dirs {
        [] if matches!(name, "metadata" | "metadata-full") => Some(Entry::Directory),
        [] if extension == ".json" && matches!(name, "metadata-v1.3" | "metadata-full-v1.3") => {
            Some(Entry::Directory)
        }
        [_] if name == "registry.npmjs.org" => Some(Entry::Directory),
        [_, _] if name.strip_prefix('@').is_some_and(package) => Some(Entry::Directory),
        [_, _] | [_, _, _] => {
            let stem = name.strip_suffix(extension)?;
            let lower = stem.to_ascii_lowercase();
            (package(stem)
                && !lower.ends_with("-lock")
                && !lower.ends_with(".lock")
                && !matches!(lower.as_str(), "npm-shrinkwrap" | "tsconfig" | "settings"))
            .then_some(Entry::File)
        }
        _ => None,
    }
}

// Inspect each component *before* opening it. The accepted shapes also bound
// recursion depth. No catch-all descent for extensions such as .json or .whl.
fn identify(tool: DeveloperCache, parents: &[&str], name: &str) -> Option<Entry> {
    use DeveloperCache::*;
    use Entry::*;
    match (tool, parents) {
        (Npm, []) if matches!(name, "content-v2" | "index-v5") => Some(Directory),
        (Npm, ["content-v2"]) if name == "sha512" => Some(Directory),
        (
            Npm,
            ["content-v2", "sha512"] | ["content-v2", "sha512", _] | ["index-v5"] | ["index-v5", _],
        ) if hex(name, 2) => Some(Directory),
        (Npm, ["content-v2", "sha512", _, _]) if hex(name, 124) => Some(File),
        (Npm, ["index-v5", _, _]) if hex(name, 60) => Some(File),
        (PipHttp, dirs) if dirs.len() < 5 && hex(name, 1) => Some(Directory),
        (PipHttp, dirs) if dirs.len() == 5 => {
            let hash = name.strip_suffix(".body").unwrap_or(name);
            (hex(hash, 56)
                && dirs
                    .iter()
                    .zip(hash.bytes())
                    .all(|(s, b)| s.as_bytes()[0] == b))
            .then_some(File)
        }
        (PipWheels, dirs) if dirs.len() < 3 && hex(name, 2) => Some(Directory),
        // pip splits a SHA-224 digest (56 hex digits) into 2/2/2/50.
        (PipWheels, [_, _, _]) if hex(name, 50) => Some(Directory),
        (PipWheels, [_, _, _, _]) if wheel(name) => Some(File),
        (Cargo, [])
            if ["index.crates.io-", "github.com-"].iter().any(|prefix| {
                name.strip_prefix(prefix).is_some_and(|hash| {
                    !hash.is_empty() && hash.bytes().all(|c| c.is_ascii_alphanumeric())
                })
            }) =>
        {
            Some(Directory)
        }
        (Cargo, [_]) if archive(name) => Some(File),
        (Pnpm, _) => pnpm_entry(parents, name),
        (Go, []) if hex(name, 2) => Some(Directory),
        (Go, [prefix]) => {
            let hash = name
                .strip_suffix("-a")
                .or_else(|| name.strip_suffix("-d"))?;
            (hex(hash, 64) && hash.starts_with(prefix)).then_some(File)
        }
        _ => None,
    }
}

pub(super) fn collect(
    tool: DeveloperCache,
    sys: &SystemInfo,
    files: &mut CollectedFiles<'_>,
    seen: &mut HashSet<TargetKey>,
    budget: &mut usize,
) {
    let roots = checked_roots(tool, |name| std::env::var_os(name), &mut files.incomplete);
    collect_roots(tool, roots, sys.is_admin, files, seen, budget);
}

fn collect_roots(
    tool: DeveloperCache,
    roots: Vec<PathBuf>,
    admin: bool,
    files: &mut CollectedFiles<'_>,
    seen: &mut HashSet<TargetKey>,
    budget: &mut usize,
) {
    for root in roots {
        if files.cancelled() {
            break;
        }
        let Ok(_pins) = pin_directory(&root, false) else {
            files.incomplete = true;
            continue;
        };
        walk(tool, &root, &root, admin, files, seen, budget);
    }
}

fn walk(
    tool: DeveloperCache,
    root: &Path,
    directory: &Path,
    admin: bool,
    files: &mut CollectedFiles<'_>,
    seen: &mut HashSet<TargetKey>,
    budget: &mut usize,
) {
    let Ok(entries) = fs::read_dir(directory) else {
        files.incomplete = true;
        return;
    };
    let relative = directory.strip_prefix(root).expect("descendant of cache");
    let parents: Vec<_> = relative.iter().filter_map(|s| s.to_str()).collect();
    // Check the entire listing for project markers before accepting any of its entries.
    let mut candidates = Vec::new();
    for entry in entries {
        if files.cancelled() {
            return;
        }
        let Ok(entry) = entry else {
            files.incomplete = true;
            return;
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            files.incomplete = true;
            continue;
        };
        if PROJECT_MARKERS
            .iter()
            .any(|marker| marker.eq_ignore_ascii_case(name))
        {
            files.incomplete = true;
            return;
        }
        let Some(kind) = identify(tool, &parents, name) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            files.incomplete = true;
            continue;
        };
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            files.incomplete = true;
            continue;
        }
        match kind {
            Entry::Directory if !meta.is_dir() => continue,
            Entry::File
                if !meta.is_file()
                    || (!files.preview_only
                        && !super::old_enough(&meta, files.modified_before)) =>
            {
                continue
            }
            _ => candidates.push((entry.path(), kind)),
        }
    }
    for (path, kind) in candidates {
        if files.cancelled() {
            return;
        }
        match kind {
            Entry::Directory => {
                let Ok(handle) =
                    open_for_verification(&path, true, FILE_LIST_DIRECTORY, FILE_SHARE_READ)
                else {
                    files.incomplete = true;
                    continue;
                };
                if handle.metadata().is_ok_and(|m| {
                    m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                }) {
                    walk(tool, root, &path, admin, files, seen, budget);
                } else {
                    files.incomplete = true;
                }
            }
            Entry::File => record_file_with_meta(&path, None, files, seen, admin, budget),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use DeveloperCache::*;

    const DAY: Duration = Duration::from_secs(86400);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!("dnd-{}-{nonce:x}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn env(&self, name: &str) -> Option<OsString> {
            matches!(name, "USERPROFILE" | "LOCALAPPDATA" | "APPDATA")
                .then(|| self.0.as_os_str().to_owned())
        }

        fn aged(&self, relative: &str) -> PathBuf {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"entry").unwrap();
            File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(SystemTime::now() - 8 * DAY)
                .unwrap();
            path
        }

        fn check(&self, tool: DeveloperCache, accepted: &[&str], rejected: &[&str]) {
            let expected: HashSet<_> = accepted.iter().map(|path| self.aged(path)).collect();
            for path in rejected {
                self.aged(path);
            }
            let roots = roots_with(tool, |name| self.env(name));
            let mut files = CollectedFiles {
                preview_only: true,
                modified_before: Some(SystemTime::now() - 7 * DAY),
                require_single_link: true,
                ..Default::default()
            };
            let mut budget = 64;
            collect_roots(
                tool,
                roots,
                false,
                &mut files,
                &mut HashSet::new(),
                &mut budget,
            );
            let paths: HashSet<_> = files.items.iter().map(|f| PathBuf::from(&f.path)).collect();
            assert_eq!(paths, expected, "{tool:?}");
            assert_eq!(files.ready.count, expected.len());
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn crossing_age_cutoff_does_not_inflate_cache_growth() {
        let dir = Fixture::new();
        let file = dir.aged(r"pnpm-cache\v11\metadata-full\registry.npmjs.org\@scope\foo.jsonl");
        let sample = |days| {
            File::options()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(SystemTime::now() - DAY * days)
                .unwrap();
            let mut files = CollectedFiles {
                preview_only: true,
                modified_before: Some(SystemTime::now() - DAY * 7),
                require_single_link: true,
                ..Default::default()
            };
            collect_roots(
                Pnpm,
                roots_with(Pnpm, |name| dir.env(name)),
                false,
                &mut files,
                &mut HashSet::new(),
                &mut 64,
            );
            (files.matched_bytes(), files.ready.bytes, files.items.len())
        };
        assert_eq!(sample(6), (Some(5), 0, 0));
        assert_eq!(sample(8), (Some(5), 5, 1));
    }

    #[test]
    fn missing_optional_roots_are_empty_but_failed_traversal_is_not_zero() {
        let dir = Fixture::new();
        let mut incomplete = false;
        let roots = checked_roots(Pnpm, |name| dir.env(name), &mut incomplete);
        assert!(roots.is_empty() && !incomplete);
        let path = dir.0.join("pnpm-cache");
        let mut files = CollectedFiles {
            preview_only: true,
            ..Default::default()
        };
        // A root disappeared after discovery but before the walker listed it.
        walk(
            Pnpm,
            &path,
            &path,
            false,
            &mut files,
            &mut HashSet::new(),
            &mut 64,
        );
        assert_eq!(files.matched_bytes(), None);
        let roots = checked_roots(Pnpm, |_| Some("relative".into()), &mut incomplete);
        assert!(roots.is_empty() && incomplete);
    }

    #[test]
    fn npm_and_pnpm_preserve_installs_stores_and_locks() {
        let dir = Fixture::new();
        let content = format!(
            r"npm-cache\_cacache\content-v2\sha512\ab\cd\{}",
            "a".repeat(124)
        );
        let index = format!(r"npm-cache\_cacache\index-v5\ab\cd\{}", "f".repeat(60));
        dir.check(
            Npm,
            &[&content, &index],
            &[
                &format!("{content}.lock"),
                &format!("{index}0"),
                &content.replace("sha512", "sha1"),
                &index.replace("index-v5", "index-v4"),
                r"npm-cache\_npx\package.json",
                r"npm-cache\_logs\report.log",
            ],
        );
        assert_eq!(roots_with(Npm, |name| dir.env(name)).len(), 1);
        dir.aged(r"npm-cache\package.json");
        assert!(roots_with(Npm, |name| dir.env(name)).is_empty());
        dir.check(
            Pnpm,
            &[
                r"pnpm-cache\metadata-v1.3\registry.npmjs.org\foo.json",
                r"pnpm-cache\metadata-full-v1.3\registry.npmjs.org\@scope\some-lib.json",
                r"pnpm-cache\metadata\registry.npmjs.org\bar.json",
                r"pnpm-cache\metadata-full\registry.npmjs.org\demo.json",
                r"pnpm-cache\v12\metadata\registry.npmjs.org\foo.json",
            ],
            &[
                r"pnpm-cache\metadata-v1.3\registry.npmjs.org\package-lock.json",
                r"pnpm-cache\metadata\registry.npmjs.org\foo.lock.json",
                r"pnpm-cache\metadata\registry.npmjs.org\private\foo.json",
                r"pnpm-cache\v12\store\registry.npmjs.org\foo.json",
                r"pnpm-cache\metadata\unknown\foo.json",
                r"pnpm-cache\store\v3\files\test.json",
                r"pnpm-cache\pnpm-lock.yaml",
            ],
        );
    }

    #[test]
    fn pnpm_v11_jsonl_stays_in_public_metadata_trees() {
        let dir = Fixture::new();
        let base = r"pnpm-cache\v11\metadata\registry.npmjs.org";
        let recent = dir.aged(&format!(r"{base}\recent.jsonl"));
        fs::write(recent, b"recent").unwrap();
        let linked = dir.aged(&format!(r"{base}\linked.jsonl"));
        fs::hard_link(linked, dir.0.join("linked")).unwrap();
        dir.check(
            Pnpm,
            &[
                r"pnpm-cache\v11\metadata\registry.npmjs.org\lib.jsonl",
                r"pnpm-cache\v11\metadata-full\registry.npmjs.org\@scope\my-lib.jsonl",
            ],
            &[
                r"pnpm-cache\v11\metadata\registry.npmjs.org\lib.json",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\private\lib.jsonl",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\@scope\sub\lib.jsonl",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\@project\package.json",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\@project\lib.jsonl",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\package-lock.jsonl",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\lib.lock.jsonl",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\lib.jsonl.lock",
                r"pnpm-cache\v11\metadata\registry.npmjs.org\npm-shrinkwrap.jsonl",
                r"pnpm-cache\v11\metadata\private.example\lib.jsonl",
                r"pnpm-cache\v11\store\registry.npmjs.org\lib.jsonl",
                r"pnpm-cache\v11\metadata-v1.3\registry.npmjs.org\lib.jsonl",
                r"pnpm-cache\v12\metadata\registry.npmjs.org\lib.jsonl",
                r"pnpm-cache\metadata\registry.npmjs.org\lib.jsonl",
                r"pnpm\store\v11\files\lib.jsonl",
            ],
        );
    }

    #[test]
    fn pip_separates_http_from_sha224_wheel_paths() {
        let dir = Fixture::new();
        let http = format!(r"pip\Cache\http-v2\a\b\c\d\e\abcde{}", "f".repeat(51));
        let wheel = format!(
            r"pip\Cache\wheels\ab\cd\ef\{}\demo-1.0-py3-none-any.whl",
            "a".repeat(50)
        );
        dir.check(
            PipWheels,
            &[
                &wheel,
                &wheel.replace(
                    "demo-1.0-py3-none-any",
                    "c_ext-2.3.4-1-cp311-cp311-win_amd64",
                ),
            ],
            &[
                &wheel.replace(&"a".repeat(50), &"a".repeat(58)),
                &wheel.replace("demo-1.0-py3-none-any.whl", "origin.json"),
                &wheel.replace("demo-1.0-py3-none-any.whl", "not-a-wheel.whl"),
                &wheel.replace("wheels", "site-packages"),
            ],
        );
        dir.check(
            PipHttp,
            &[
                &http,
                &format!("{http}.body"),
                &http.replace("http-v2", "http"),
            ],
            &[
                &http.replace("abcde", "abcdf"),
                &format!("{http}.lock"),
                &format!("{http}0"),
                &http.replace("http-v2", "unknown"),
            ],
        );
    }

    #[test]
    fn cargo_only_accepts_versioned_downloads_in_registry_cache() {
        Fixture::new().check(
            Cargo,
            &[
                r".cargo\registry\cache\index.crates.io-example\sample-1.0.0.crate",
                r".cargo\registry\cache\github.com-1ecc6299db9ec823\other-lib-0.3.0-rc.1.crate",
            ],
            &[
                r".cargo\registry\cache\index.crates.io-example\sample.crate",
                r".cargo\registry\cache\index.crates.io-example\sample-1.0.0.crate.lock",
                r".cargo\registry\cache\unknown\sample-1.0.0.crate",
                r".cargo\registry\src\index.crates.io-example\sample-1.0.0.crate",
                r".cargo\git\index.crates.io-example\sample-1.0.0.crate",
                r".cargo\bin\rustup.exe",
                r".cargo\credentials.toml",
            ],
        );
    }

    #[test]
    fn go_excludes_new_files_projects_multiple_links_and_reparse_points() {
        let dir = Fixture::new();
        let entry = |prefix: &str| format!(r"go-build\{prefix}\{prefix}{}-d", "1".repeat(62));
        let old = entry("ab");
        let new = dir.aged(&entry("ac"));
        fs::write(new, b"recent").unwrap();
        let linked = dir.aged(&entry("ad"));
        fs::hard_link(linked, dir.0.join("linked")).unwrap();
        let outside = dir.aged(&entry("af").replace(r"go-build\af", "elsewhere"));
        // Creating symlinks may require a local privilege on Windows.
        let _ = std::os::windows::fs::symlink_dir(
            outside.parent().unwrap(),
            dir.0.join(r"go-build\af"),
        );
        dir.check(
            Go,
            &[&old, &old.replace("-d", "-a")],
            &[
                &entry("ae"),
                r"go-build\ae\go.mod",
                r"go-build\README",
                r"go-build\trim.txt",
                &old.replace("-d", "-x"),
                &old.replace(r"\ab\", r"\ff\"),
                &format!("{old}.lock"),
            ],
        );
    }

    #[test]
    fn explicit_overrides_win_and_invalid_overrides_never_fall_back() {
        let dir = Fixture::new();
        let custom = dir.0.join("custom cache");
        for (tool, variable, suffix, default) in [
            (Npm, "npm_config_cache", "_cacache", r"npm-cache\_cacache"),
            (Pnpm, "XDG_CACHE_HOME", "pnpm", "pnpm-cache"),
            (
                Cargo,
                "CARGO_HOME",
                r"registry\cache",
                r".cargo\registry\cache",
            ),
            (PipHttp, "PIP_CACHE_DIR", "http-v2", r"pip\Cache\http-v2"),
            (PipWheels, "PIP_CACHE_DIR", "wheels", r"pip\Cache\wheels"),
            (Go, "GOCACHE", "", "go-build"),
        ] {
            fs::create_dir_all(dir.0.join(default)).unwrap();
            fs::create_dir_all(custom.join(suffix)).unwrap();
            let resolve = |value: &str| {
                roots_with(tool, |name| {
                    if name == variable {
                        Some(value.into())
                    } else {
                        dir.env(name)
                    }
                })
            };
            assert_eq!(
                roots_with(tool, |name| dir.env(name)),
                [dir.0.join(default)]
            );
            assert_eq!(resolve(custom.to_str().unwrap()), [custom.join(suffix)]);
            for bad in [
                "",
                "x",
                "off",
                r"C:\",
                r"\\host\cache",
                r"\\?\C:\cache",
                r"C:\cache\..\other",
                r"C:\%USERPROFILE%",
                r"C:\$HOME",
                r"C:\cache*",
                r"C:\cache?",
                r"C:\cache:stream",
                r"C:\node_modules\cache",
            ] {
                assert!(resolve(bad).is_empty(), "{tool:?} {bad}");
            }
        }
        dir.aged(r"custom cache\package.json");
        assert!(roots_with(Npm, |_| Some(custom.as_os_str().to_owned())).is_empty());
    }
}
