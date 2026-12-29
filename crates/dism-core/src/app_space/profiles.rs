//! App locations are fixed, local paths. Categories explain usage only.
//! They never grant cleanup permission or create arbitrary scan targets.
use super::{safe_root, skip_attrs, Category, Profile, Root};
use crate::scan_progress::ScanProgress;
use crate::win_util::normalize_win_path;
use anyhow::{ensure, Result};
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};
use Category::{Cache, Data, Install, Protected, Runtime, Update};

#[derive(Clone, Copy)]
enum Base {
    Home,
    Local,
    Roaming,
    Program,
    Shared,
}
use Base::*;

const CODEX_PACKAGE: &str = "OpenAI.Codex_2p2nqsd0c76g0";

fn valid_base(path: &Path) -> bool {
    if path.to_string_lossy().contains('%') || !safe_root(path) {
        return false;
    }
    match path.symlink_metadata() {
        Ok(m) => m.is_dir() && !skip_attrs(m.file_attributes()),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

pub(super) fn discover(progress: &ScanProgress, package_hints: &[String]) -> Result<Vec<Profile>> {
    discover_with(progress, package_hints, registered_names, |name| {
        std::env::var_os(name).map(PathBuf::from)
    })
}

fn discover_with(
    progress: &ScanProgress,
    package_hints: &[String],
    registered: impl FnOnce(&ScanProgress) -> Result<Vec<String>>,
    env: impl Fn(&str) -> Option<PathBuf>,
) -> Result<Vec<Profile>> {
    progress.check()?;
    ensure!(
        package_hints.len() <= 4096
            && package_hints
                .iter()
                .all(|name| crate::windows_apps::package_folder_name(name).is_some()),
        "Expected at most 4096 valid WindowsApps package names"
    );
    let native = env("ProgramW6432").or_else(|| env("ProgramFiles"));
    let programs = [native.clone(), env("ProgramFiles(x86)")];
    let home = [env("USERPROFILE")];
    let local = [env("LOCALAPPDATA")];
    let roaming = [env("APPDATA")];
    let shared = [env("PROGRAMDATA")];

    let mut bases = HashMap::new();
    let mut profile = |id, name, rules: &[&'static str], locations: &[(Base, Category, &str)]| {
        let mut roots = vec![];
        let mut seen = HashSet::new();
        let mut partial = false;
        for &(base, category, suffix) in locations {
            let dirs: &[Option<PathBuf>] = match base {
                Home => &home,
                Local => &local,
                Roaming => &roaming,
                Program => &programs,
                Shared => &shared,
            };
            // The secondary x86 programs root is optional on 32-bit Windows.
            if dirs[0].is_none() {
                partial = true;
            }
            for directory in dirs.iter().flatten() {
                if !*bases
                    .entry(directory)
                    .or_insert_with(|| valid_base(directory))
                {
                    partial = true;
                    continue;
                }
                let path = directory.join(suffix);
                if seen.insert(normalize_win_path(&path)) {
                    roots.push(Root { path, category });
                }
            }
        }
        Profile {
            id,
            name,
            rule_ids: rules.to_vec(),
            roots,
            partial,
        }
    };

    // Never traverse all of Packages, Tencent, Documents or a browser's parent vendor.
    let mut codex = profile(
        "codex",
        "Codex",
        &["clean-088", "clean-100"],
        &[
            (Home, Protected, ".codex"),
            (Home, Runtime, r".cache\codex-runtimes"),
            (Local, Data, r"OpenAI\Codex"),
            (Local, Data, r"Packages\OpenAI.Codex_2p2nqsd0c76g0"),
        ],
    );
    let mut nvidia = profile(
        "nvidia",
        "NVIDIA",
        &["clean-077", "clean-098", "clean-099"],
        &[
            (Program, Install, "NVIDIA"),
            (Program, Install, "NVIDIA Corporation"),
            (Program, Runtime, r"NVIDIA GPU Computing Toolkit\CUDA"),
            (Shared, Data, "NVIDIA"),
            (Shared, Data, "NVIDIA Corporation"),
            (Local, Data, "NVIDIA"),
            (Local, Data, "NVIDIA Corporation"),
            (Home, Data, r"AppData\LocalLow\NVIDIA"),
            (Roaming, Data, "NVIDIA"),
        ],
    );
    if let Some(base) = native.filter(|p| valid_base(p)) {
        add_packages(
            &base.join("WindowsApps"),
            &mut codex,
            &mut nvidia,
            progress,
            package_hints,
            registered,
            Path::read_dir,
        )?;
    } else {
        codex.partial = true;
        nvidia.partial = true;
    }

    let wechat = profile(
        "wechat",
        "WeChat & WeCom",
        &["clean-008"],
        &[
            (Program, Install, r"Tencent\WeChat"),
            (Program, Install, r"Tencent\Weixin"),
            (Program, Install, r"Tencent\WXWork"),
            (Local, Install, r"Programs\WeChat"),
            (Local, Install, r"Programs\Weixin"),
            (Local, Protected, r"Tencent\WeChat"),
            (Local, Protected, r"Tencent\Weixin"),
            (Shared, Data, r"Tencent\WeChat"),
            (Shared, Data, r"Tencent\Weixin"),
            (Roaming, Protected, r"Tencent\WeChat"),
            (Roaming, Protected, r"Tencent\xwechat"),
            (Roaming, Protected, r"Tencent\WXWork"),
            (Home, Protected, r"Documents\WeChat Files"),
            (Home, Protected, r"Documents\xwechat_files"),
            (Home, Protected, r"Documents\WXWork"),
        ],
    );
    let qq = profile(
        "qq",
        "QQ",
        &["clean-108"],
        &[
            (Program, Install, r"Tencent\QQ"),
            (Program, Install, r"Tencent\QQNT"),
            (Local, Install, r"Programs\QQ"),
            (Local, Protected, r"Tencent\QQ"),
            (Local, Protected, r"Tencent\QQNT"),
            (Local, Protected, r"Tencent\QQGuild"),
            (Roaming, Protected, r"Tencent\QQ"),
            (Roaming, Protected, r"Tencent\QQNT"),
            (Roaming, Protected, "qq_guild"),
            (Home, Protected, r"Documents\Tencent Files"),
            (Home, Protected, r"Documents\QQ Files"),
        ],
    );
    let chrome = profile(
        "chrome",
        "Google Chrome",
        &["clean-006", "clean-079"],
        &[
            (Program, Install, r"Google\Chrome"),
            (Local, Install, r"Google\Chrome\Application"),
            (Local, Protected, r"Google\Chrome\User Data"),
        ],
    );
    let edge = profile(
        "edge",
        "Microsoft Edge",
        &["clean-005", "clean-078"],
        &[
            (Program, Install, r"Microsoft\Edge"),
            (Program, Runtime, r"Microsoft\EdgeCore"),
            (Program, Runtime, r"Microsoft\EdgeWebView"),
            (Program, Update, r"Microsoft\EdgeUpdate"),
            (Shared, Update, r"Microsoft\EdgeUpdate"),
            (Local, Install, r"Microsoft\Edge\Application"),
            (Local, Protected, r"Microsoft\Edge\User Data"),
        ],
    );
    let vscode = profile(
        "vscode",
        "Visual Studio Code",
        &["clean-010", "clean-091"],
        &[
            (Program, Install, "Microsoft VS Code"),
            (Local, Install, r"Programs\Microsoft VS Code"),
            (Home, Protected, ".vscode"),
            (Roaming, Protected, "Code"),
        ],
    );
    let jetbrains = profile(
        "jetbrains",
        "JetBrains",
        &["clean-024"],
        &[
            (Program, Install, "JetBrains"),
            (Roaming, Protected, "JetBrains"),
            (Local, Data, "JetBrains"),
        ],
    );
    progress.check()?;
    Ok(vec![
        codex, nvidia, wechat, qq, chrome, edge, vscode, jetbrains,
    ])
}

fn package(name: &str) -> Option<(&'static str, Category)> {
    let name = name.to_ascii_lowercase();
    let product = crate::windows_apps::package_folder_name(&name)?;
    let publisher = name.rsplit('_').next()?;
    match (product, publisher) {
        ("openai.codex", "2p2nqsd0c76g0") => Some(("codex", Install)),
        ("nvidiacorp.nvidiacontrolpanel", "56jybvy8sckqj") => Some(("nvidia", Install)),
        (runtime, "3k8sg7r9htsxt")
            if runtime
                .strip_prefix("openai.codexprimaryruntime.v")
                .is_some_and(|v| {
                    v.split('-')
                        .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                }) =>
        {
            Some(("codex", Runtime))
        }
        _ => None,
    }
}

// Only key names are hints. Never inspect, resolve or follow paths supplied in
// registry values, and never use these records to infer package ownership.
fn registered_names(progress: &ScanProgress) -> Result<Vec<String>> {
    let mut names = vec![];
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(crate::appx::PACKAGES_SUBKEY) {
        for name in key.enum_keys().take(8192) {
            progress.check()?;
            if let Ok(name) = name {
                if package(&name).is_some() {
                    names.push(name);
                }
            }
        }
    }
    Ok(names)
}

// A standard user may have traversal rights to known packages without being
// allowed to list WindowsApps itself. Lock the parent for attributes only.
fn add_packages(
    path: &Path,
    codex: &mut Profile,
    nvidia: &mut Profile,
    progress: &ScanProgress,
    package_hints: &[String],
    registered: impl FnOnce(&ScanProgress) -> Result<Vec<String>>,
    list: impl FnOnce(&Path) -> std::io::Result<std::fs::ReadDir>,
) -> Result<()> {
    let unavailable = |c: &mut Profile, n: &mut Profile| {
        c.partial = true;
        n.partial = true;
    };
    if !safe_root(path) {
        unavailable(codex, nvidia);
        return Ok(());
    }
    let _guard = match super::open_for_verification(
        path,
        true,
        0,
        super::FILE_SHARE_READ | super::FILE_SHARE_WRITE,
    ) {
        Ok(handle)
            if handle
                .metadata()
                .is_ok_and(|m| m.is_dir() && !skip_attrs(m.file_attributes())) =>
        {
            handle
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        _ => {
            unavailable(codex, nvidia);
            return Ok(());
        }
    };
    let mut names = Vec::new();
    let mut complete = true;
    if let Ok(entries) = list(path) {
        for (index, entry) in entries.enumerate() {
            progress.check()?;
            if index >= 8192 {
                complete = false;
                break;
            }
            match entry {
                Ok(entry) => {
                    if let Ok(name) = entry.file_name().into_string() {
                        names.push(name);
                    }
                }
                Err(_) => complete = false,
            }
        }
    } else {
        complete = false;
    }
    if !complete {
        // Neither source proves all old/staged packages have been found.
        unavailable(codex, nvidia);
        names.extend_from_slice(package_hints);
        names.extend(registered(progress)?);
    }
    let mut seen = HashSet::new();
    for name in names {
        progress.check()?;
        let Some((app, category)) = package(&name) else {
            continue;
        };
        if !seen.insert(name.to_ascii_lowercase()) {
            continue;
        }
        let profile = if app == "codex" {
            &mut *codex
        } else {
            &mut *nvidia
        };
        let child = path.join(name);
        match child.symlink_metadata() {
            Ok(m) if m.is_dir() && !skip_attrs(m.file_attributes()) => {
                profile.roots.push(Root {
                    path: child,
                    category,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            _ => profile.partial = true,
        }
    }
    Ok(())
}

fn web_cache(name: &str) -> bool {
    matches!(name, "cache" | "code cache" | "gpucache")
}

fn browser_profile(name: &str) -> bool {
    matches!(name, "default" | "guest profile" | "system profile")
        || name
            .strip_prefix("profile ")
            .is_some_and(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|c| c.is_ascii_digit()))
}

fn ide_profile(name: &str) -> bool {
    [
        "intellijidea",
        "ideaic",
        "pycharm",
        "pycharmce",
        "rider",
        "goland",
        "webstorm",
        "clion",
        "datagrip",
        "dataspell",
        "phpstorm",
        "rubymine",
        "rustrover",
        "aqua",
        "writerside",
    ]
    .iter()
    .any(|prefix| {
        name.strip_prefix(prefix).is_some_and(|v| {
            v.starts_with("20")
                && v.len() <= 12
                && v.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        })
    })
}

fn sensitive(leaf: &str) -> bool {
    [
        "cookies",
        "sessions",
        "archived_sessions",
        "file-history",
        "indexeddb",
        "local storage",
        "session storage",
        "chat",
        "msg",
        "filestorage",
        "login data",
        "history",
        "web data",
        "preferences",
        "secure preferences",
        "auth.json",
        "config.toml",
        "settings.json",
    ]
    .iter()
    .any(|prefix| leaf.starts_with(prefix))
        || leaf.split('.').any(|ext| {
            matches!(
                ext,
                "bak" | "backup" | "db" | "sqlite" | "sqlite3" | "ldb" | "jsonl"
            )
        })
}

// Folder labels are limited to known prefixes. Never show the file itself,
// account directories, arbitrary project names, or individual conversations.
pub(super) fn classify(app_id: &str, root: &Root, relative: &Path) -> Option<(Category, PathBuf)> {
    if matches!(root.category, Runtime | Update)
        || (root.category == Install && !matches!(app_id, "nvidia" | "jetbrains"))
    {
        return None;
    }
    let base = root.path.file_name()?.to_str()?;
    let dirs = relative.parent()?;
    let mut components = dirs.iter();
    let mut part = || {
        components
            .next()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let a = part();
    let b = part();
    let c = part();
    let mut classify = match app_id {
        "codex" if base.eq_ignore_ascii_case(".codex") => match a.as_str() {
            ".tmp" | "tmp" | "cache" => (Cache, 1),
            ".sandbox-bin" => (Runtime, 1),
            "sessions" | "archived_sessions" | "plugins" | "skills" => (Protected, 1),
            "" if dirs.as_os_str().is_empty()
                && relative
                    .file_name()?
                    .to_str()?
                    .to_ascii_lowercase()
                    .contains(".tmp-") =>
            {
                (Cache, 0)
            }
            _ => return None,
        },
        "codex" if base.eq_ignore_ascii_case(CODEX_PACKAGE) && a == "localcache" => {
            if b == "windows-updates" {
                (Update, 2)
            } else if b
                .strip_prefix("codex-windows-runtime-framework-")
                .is_some_and(|v| v.len() == 6 && v.bytes().all(|c| c.is_ascii_alphanumeric()))
            {
                (Runtime, 1)
            } else if b == "roaming"
                && c == "codex"
                && part() == "web"
                && part() == "codex"
                && part() == "default"
            {
                match part().as_str() {
                    n if web_cache(n) => (Cache, 7),
                    "partitions" if part() == "codex-browser-app" && web_cache(&part()) => {
                        (Cache, 9)
                    }
                    _ => (Protected, 6),
                }
            } else {
                return None;
            }
        }
        "nvidia" => match (a.as_str(), b.as_str(), c.as_str()) {
            ("nvidia app", "updateframework", "ota-artifacts") => (Update, 3),
            ("installer2" | "downloader", _, _) => (Update, 1),
            ("cuda" | "cudnn", _, _) => (Runtime, 1),
            ("dxcache" | "glcache" | "nv_cache" | "computecache", _, _)
                if root.category == Data =>
            {
                (Cache, 1)
            }
            _ => return None,
        },
        "wechat"
            if root.category == Protected
                && root
                    .path
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case("Tencent")) =>
        {
            match (base.to_ascii_lowercase().as_str(), a.as_str()) {
                ("wechat", "patch") | ("xwechat", "update") | ("wxwork", "updata") => (Update, 1),
                _ => return None,
            }
        }
        "qq" if base.eq_ignore_ascii_case("qq_guild") && web_cache(&a) => (Cache, 1),
        "chrome" | "edge" if base.eq_ignore_ascii_case("User Data") && browser_profile(&a) => {
            if web_cache(&b) {
                (Cache, 2)
            } else if b == "service worker" && c == "cachestorage" {
                (Cache, 3)
            } else {
                return None;
            }
        }
        "vscode" if base.eq_ignore_ascii_case("Code") => match a.as_str() {
            "cache"
            | "code cache"
            | "gpucache"
            | "cachedextensionvsixs"
            | "cacheddata"
            | "dawngraphitecache"
            | "dawnwebgpucache"
            | "logs"
            | "crashpad" => (Cache, 1),
            "user" | "backups" => (Protected, 1),
            _ => return None,
        },
        "vscode" if base.eq_ignore_ascii_case(".vscode") && a == "extensions" => (Data, 1),
        "jetbrains" if root.category == Data => match (a.as_str(), b.as_str()) {
            ("toolbox", "apps") => (Install, 2),
            ("toolbox", "downloads") => (Update, 2),
            (ide, "log" | "tmp" | "caches" | "index") if ide_profile(ide) => (Cache, 2),
            (ide, "localhistory" | "workspace" | "shelf") if ide_profile(ide) => (Protected, 2),
            (ide, "jbr") if ide_profile(ide) => (Runtime, 2),
            _ => return None,
        },
        _ => return None,
    };
    if classify.0 == Cache
        && relative
            .iter()
            .skip(classify.1)
            .filter_map(|s| s.to_str())
            .any(|s| sensitive(&s.to_ascii_lowercase()))
    {
        classify = (Protected, 0)
    }
    Some((classify.0, dirs.iter().take(classify.1).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_registry(_: &ScanProgress) -> Result<Vec<String>> {
        panic!("Unexpected registry fallback");
    }

    const CODEX: &str = "OpenAI.Codex_26.1.2.3_x64__2p2nqsd0c76g0";
    const NVIDIA: &str = "NVIDIACorp.NVIDIAControlPanel_8.1.0.0_x64__56jybvy8sckqj";

    #[test]
    fn rejects_bad_hints_before_accessing_any_directories() {
        for hints in [
            vec![CODEX.to_owned(); 4097],
            vec!["x".repeat(129)],
            vec![format!(r"..\{CODEX}")],
            vec![format!(r"C:\WindowsApps\{CODEX}")],
            vec![format!(r"{CODEX}\child")],
            vec![format!("{CODEX}:stream")],
            vec![CODEX.replace("26.1", "65536.1")],
        ] {
            assert!(
                discover_with(&ScanProgress::default(), &hints, no_registry, |_| {
                    panic!("Unexpected filesystem access")
                })
                .is_err()
            );
        }
    }

    #[test]
    fn listing_denied_rechecks_only_known_package_leaves_and_stays_partial() -> Result<()> {
        let base = std::env::temp_dir().join(format!(
            "dn-space-packages-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        std::fs::create_dir(&base)?;
        let fake = CODEX.replace("2p2nqsd0c76g0", "123456789abcd");
        let absent = CODEX.replace("26.1", "25.1");
        let file = CODEX.replace("26.1", "27.1");
        for name in [CODEX, NVIDIA, &fake] {
            std::fs::create_dir(base.join(name))?;
        }
        std::fs::write(base.join(&file), b"file")?;
        let empty = |id| Profile {
            id,
            name: id,
            rule_ids: vec![],
            roots: vec![],
            partial: false,
        };
        let (mut codex, mut nvidia) = (empty("codex"), empty("nvidia"));
        let progress = ScanProgress::default();
        add_packages(
            &base,
            &mut codex,
            &mut nvidia,
            &progress,
            &[
                CODEX.into(),
                CODEX.to_ascii_lowercase(),
                fake.clone(),
                absent,
                file.clone(),
            ],
            |_| Ok(vec![CODEX.into(), NVIDIA.into(), format!(r"..\{CODEX}")]),
            |_| Err(std::io::ErrorKind::PermissionDenied.into()),
        )?;
        assert!(codex.partial && nvidia.partial);
        assert_eq!(codex.roots.len(), 1);
        assert_eq!(codex.roots[0].path, base.join(CODEX));
        assert_eq!(nvidia.roots.len(), 1);
        assert_eq!(nvidia.roots[0].path, base.join(NVIDIA));

        std::fs::remove_file(base.join(file))?;
        let (mut codex, mut nvidia) = (empty("codex"), empty("nvidia"));
        add_packages(
            &base,
            &mut codex,
            &mut nvidia,
            &progress,
            &[CODEX.into()],
            no_registry,
            Path::read_dir,
        )?;
        assert!(!codex.partial && !nvidia.partial);
        assert_eq!(codex.roots.len(), 1);
        assert_eq!(nvidia.roots.len(), 1);
        for name in [CODEX, NVIDIA, &fake] {
            std::fs::remove_dir(base.join(name))?;
        }
        std::fs::remove_dir(base)?;
        Ok(())
    }

    #[test]
    fn mappings_use_only_known_rules_and_specific_roots() -> Result<()> {
        // A missing synthetic profile is enough to check the list without
        // reading the host's actual application directories.
        let base = std::env::temp_dir().join(format!("dn-profile-test-{}", std::process::id()));
        let profiles = discover_with(&ScanProgress::default(), &[], no_registry, |env| {
            let key = match env {
                "ProgramW6432" => "ProgramFiles",
                other => other,
            };
            Some(base.join(key))
        })?;
        assert_eq!(profiles.len(), 8);
        let catalog = crate::catalog::parse_embedded_catalog()?;
        let mut ids = HashSet::new();
        for p in profiles {
            assert!(!p.roots.is_empty() && !p.rule_ids.is_empty());
            for id in p.rule_ids {
                assert!(ids.insert(id) && id != crate::catalog::ARCHIVE_RULE_ID);
                assert!(catalog.cleanup_rules.iter().any(|r| r.id == id), "{id}");
            }
            let mut paths = HashSet::new();
            for root in p.roots {
                assert!(root.path.starts_with(&base));
                assert!(paths.insert(normalize_win_path(&root.path)));
                let name = root.path.file_name().unwrap().to_str().unwrap();
                assert!(!matches!(
                    name,
                    "WindowsApps"
                        | "Packages"
                        | "Documents"
                        | "Tencent"
                        | "Programs"
                        | "Microsoft"
                        | "Google"
                ));
            }
        }
        Ok(())
    }

    #[test]
    fn missing_environment_roots_are_not_measured_as_zero() -> Result<()> {
        let progress = ScanProgress::default();
        let profiles = discover_with(&progress, &[], no_registry, |_| None)?;
        assert!(profiles.iter().all(|p| p.partial && p.roots.is_empty()));
        let base = std::env::temp_dir().join("dn-missing-environment-test");
        let profiles = discover_with(&progress, &[], no_registry, |key| {
            (!key.starts_with("Program")).then(|| base.join(key))
        })?;
        assert!(profiles.iter().all(|p| p.partial && !p.roots.is_empty()));
        Ok(())
    }

    #[test]
    fn rejects_redirected_paths_and_honors_cancellation() -> Result<()> {
        for path in [
            r"C:\",
            r"C:\x\..\Windows",
            r"C:\Users\*",
            r"\\server\share",
            r"\\?\C:\Users",
            r"relative",
            r"C:\%USERPROFILE%",
        ] {
            assert!(!valid_base(Path::new(path)), "{path}");
        }
        let progress = ScanProgress::default();
        let profiles = discover_with(&progress, &[], no_registry, |_| {
            Some(PathBuf::from(r"C:\Users\*"))
        })?;
        assert!(profiles.iter().all(|p| p.partial && p.roots.is_empty()));
        progress.cancel();
        assert!(discover_with(&progress, &[], no_registry, |_| panic!("cancelled")).is_err());
        Ok(())
    }

    #[test]
    fn package_name_and_publisher_must_both_match() {
        assert_eq!(
            package("OpenAI.Codex_26.1.2.3_x64__2p2nqsd0c76g0"),
            Some(("codex", Install))
        );
        assert_eq!(
            package("OpenAI.CodexPrimaryRuntime.v26-1221-1159-0_26.12.1.0_x64__3k8sg7r9htsxt"),
            Some(("codex", Runtime))
        );
        assert_eq!(
            package("NVIDIACorp.NVIDIAControlPanel_8.1.0.0_x64__56jybvy8sckqj"),
            Some(("nvidia", Install))
        );
        for name in [
            "OpenAI.Codex_26.1.2.3_x64__123456789abcd",
            "OpenAI.CodexX_26.1.2.3_x64__2p2nqsd0c76g0",
            "OpenAI.Codex_26.1.2.3_x64_en-US_2p2nqsd0c76g0",
            "OpenAI.CodexPrimaryRuntime.vbad_26.1.2.3_x64__3k8sg7r9htsxt",
        ] {
            assert!(package(name).is_none(), "{name}");
        }
    }

    #[test]
    fn separates_cache_update_and_protected_user_data() {
        for (app, root, default, file, expected) in [
            ("codex", ".codex", Protected, r"cache\sample", Cache),
            (
                "codex",
                ".codex",
                Protected,
                r"cache\private.bak",
                Protected,
            ),
            (
                "codex",
                ".codex",
                Protected,
                r"archived_sessions\private.jsonl",
                Protected,
            ),
            (
                "codex",
                ".codex",
                Protected,
                r"sessions\private\Cache\data",
                Protected,
            ),
            (
                "codex",
                CODEX_PACKAGE,
                Data,
                r"LocalCache\windows-updates\prepared.msix",
                Update,
            ),
            (
                "codex",
                CODEX_PACKAGE,
                Data,
                r"LocalCache\Roaming\Codex\web\Codex\Default\Partitions\codex-browser-app\Cache\blob",
                Cache,
            ),
            (
                "nvidia",
                "NVIDIA Corporation",
                Data,
                r"NVIDIA app\UpdateFramework\ota-artifacts\grd\foo",
                Update,
            ),
            ("nvidia", "NVIDIA", Data, r"DXCache\shader", Cache),
            (
                "wechat",
                r"Tencent\WeChat",
                Protected,
                r"patch\update.zip",
                Update,
            ),
            (
                "wechat",
                r"Documents\WXWork",
                Protected,
                r"updata\user_photo.jpg",
                Protected,
            ),
            (
                "wechat",
                "WeChat Files",
                Protected,
                r"private\Cache\chat.png",
                Protected,
            ),
            ("qq", "qq_guild", Protected, r"Code Cache\blob", Cache),
            ("qq", "qq_guild", Protected, r"cache\private.db", Protected),
            (
                "qq",
                "Tencent Files",
                Protected,
                r"private\Cache\message",
                Protected,
            ),
            (
                "chrome",
                "User Data",
                Protected,
                r"Default\Cache\data_0",
                Cache,
            ),
            (
                "chrome",
                "User Data",
                Protected,
                r"Default\cache\Cookies",
                Protected,
            ),
            (
                "edge",
                "User Data",
                Protected,
                r"Profile 3\Service Worker\CacheStorage\blob",
                Cache,
            ),
            (
                "edge",
                "User Data",
                Protected,
                r"private\GPUCache\blob",
                Protected,
            ),
            ("vscode", "Code", Protected, r"CachedData\file", Cache),
            (
                "vscode",
                "Code",
                Protected,
                r"User\private\settings.json",
                Protected,
            ),
            (
                "jetbrains",
                "JetBrains",
                Data,
                r"IdeaIC2025.3\tmp\file",
                Cache,
            ),
            (
                "jetbrains",
                "JetBrains",
                Data,
                r"IdeaIC2025.3\LocalHistory\private",
                Protected,
            ),
            (
                "jetbrains",
                "JetBrains",
                Data,
                r"Toolbox\apps\IDE\bin",
                Install,
            ),
        ] {
            let root = Root {
                path: root.into(),
                category: default,
            };
            let file = Path::new(file);
            let (category, dir) = classify(app, &root, file).unwrap_or((default, PathBuf::new()));
            assert_eq!(category, expected, "{}", file.display());
            assert!(file.parent().unwrap().starts_with(&dir));
            assert!(!dir.to_string_lossy().contains("private"));
        }
    }
}
