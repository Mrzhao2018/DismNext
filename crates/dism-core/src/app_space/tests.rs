use super::*;
use crate::scan_progress::ScanCancelled;
use std::os::windows::fs::{symlink_dir, OpenOptionsExt};
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
use Category::{Cache, Data, Install, Protected};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "dn-space-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn file(&self, name: &str, bytes: usize) -> u64 {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, vec![42; bytes]).unwrap();
        let attrs = path.metadata().unwrap().file_attributes();
        AllocationScan::measure_file(&path, attrs).unwrap().0
    }

    fn link(&self, name: &str, other: &str) {
        let alias = self.0.join(other);
        fs::create_dir_all(alias.parent().unwrap()).unwrap();
        fs::hard_link(self.0.join(name), alias).unwrap();
    }

    fn profile(&self, id: &'static str, paths: &[(&str, Category)]) -> Profile {
        Profile {
            id,
            name: id,
            rule_ids: vec!["clean-100"],
            partial: false,
            roots: paths
                .iter()
                .map(|(name, category)| Root {
                    path: self.0.join(name),
                    category: *category,
                })
                .collect(),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn scan(profiles: Vec<Profile>) -> AppSpaceReport {
    scan_profiles(profiles, &ScanProgress::default()).unwrap()
}

#[test]
fn crossing_root_app_and_category_boundaries_never_double_counts() {
    let f = Fixture::new();
    let private = f.file("alpha/install/main.bin", 90_000);
    let local = f.file("alpha/install/local.dat", 14_200);
    f.link("alpha/install/local.dat", "alpha/other/local-copy.dat");
    let same_app = f.file("alpha/install/cross.dat", 19_100);
    f.link("alpha/install/cross.dat", "alpha/data/other.dat");
    let cross_app = f.file("alpha/install/shared.dat", 25_000);
    f.link("alpha/install/shared.dat", "beta/shared1.dat");
    f.link("alpha/install/shared.dat", "beta/shared2.dat");
    let external = f.file("beta/attached.bin", 12_345);
    f.link("beta/attached.bin", "outside/unknown.bin");
    let other = f.file("beta/private.bin", 6_000);

    for swap in [true, false] {
        let mut profiles = vec![
            f.profile(
                "alpha",
                &[
                    ("alpha/install", Install),
                    ("alpha/other", Install),
                    ("alpha/data", Data),
                ],
            ),
            f.profile("beta", &[("beta", Install)]),
        ];
        if swap {
            profiles.reverse()
        }
        let report = scan(profiles);
        assert!(!report.partial);
        let [alpha, beta] = report.apps.as_slice() else {
            panic!("missing app")
        };
        assert_eq!(alpha.id, "alpha");
        assert_eq!(alpha.exclusive_bytes, Some(private + local + same_app));
        assert_eq!(alpha.cross_category_bytes, Some(same_app));
        assert_eq!(alpha.shared_bytes, Some(cross_app));
        assert_eq!(
            alpha.allocated_bytes,
            Some(private + local + cross_app + same_app)
        );
        assert_eq!(beta.shared_bytes, Some(cross_app + external));
        assert_eq!(beta.exclusive_bytes, Some(other));
        assert_eq!(beta.cross_category_bytes, Some(0));
        assert_eq!(report.shared_bytes, Some(cross_app + external));
        assert_eq!(
            report.allocated_bytes,
            Some(private + local + same_app + cross_app + external + other)
        );
        assert_eq!((report.file_count, report.hard_link_aliases), (6, 4));
        for app in report.apps {
            assert_eq!(
                app.locations
                    .iter()
                    .map(|l| l.allocated_bytes.unwrap())
                    .sum::<u64>()
                    + app.cross_category_bytes.unwrap(),
                app.exclusive_bytes.unwrap()
            );
        }
    }
}

#[test]
fn cross_category_exclusivity_requires_all_links_to_belong_to_one_app() {
    let f = Fixture::new();
    let bytes = f.file(".codex/cache/item.bin", 130_000);
    f.link(".codex/cache/item.bin", ".codex/sessions/other.bin");
    let other = f.file("other/local.bin", 6_000);
    let codex = || f.profile("codex", &[(".codex", Protected)]);
    let report = scan(vec![f.profile("other", &[("other", Data)]), codex()]);
    let app = &report.apps[0];
    assert_eq!(app.id, "codex");
    assert_eq!(app.exclusive_bytes, Some(bytes));
    assert_eq!(app.cross_category_bytes, Some(bytes));
    assert!(app
        .locations
        .iter()
        .all(|row| row.allocated_bytes == Some(0)));
    assert_eq!(report.shared_bytes, Some(0));
    assert_eq!(report.allocated_bytes, Some(bytes + other));

    f.link(".codex/cache/item.bin", "outside/third.bin");
    for include_outside in [false, true] {
        let mut profiles = vec![codex()];
        if include_outside {
            profiles.push(f.profile("outside", &[("outside", Data)]));
        }
        let report = scan(profiles);
        assert_eq!(report.allocated_bytes, Some(bytes));
        assert_eq!(report.shared_bytes, Some(bytes));
        assert_eq!(report.file_count, 1);
        assert_eq!(
            report.hard_link_aliases,
            if include_outside { 2 } else { 1 }
        );
        for app in report.apps {
            assert_eq!(app.allocated_bytes, Some(bytes));
            assert_eq!(app.shared_bytes, Some(bytes));
            assert_eq!(app.exclusive_bytes, Some(0));
            assert_eq!(app.cross_category_bytes, Some(0));
        }
    }
}

#[test]
fn changed_link_metadata_cannot_establish_cross_category_ownership() {
    let f = Fixture::new();
    f.file("app/file", 13_000);
    let key = FileIdentity::read(&fs::File::open(f.0.join("app/file")).unwrap()).unwrap();
    let mut inventory = Inventory {
        app_totals: vec![AppTotals::default()],
        ..Inventory::default()
    };
    for (category, bytes) in [(Cache, 16_384), (Data, 20_480)] {
        let location = inventory.location(0, category, &f.0.join("app"));
        inventory.record(
            &[location],
            Some(FileAllocation {
                bytes,
                link_count: 2,
                linked: Some(key),
            }),
        );
    }
    let report = inventory
        .finish(
            vec![f.profile("app", &[("app", Data)])],
            &ScanProgress::default(),
        )
        .unwrap();
    assert!(report.partial && report.apps[0].partial);
    assert_eq!(report.shared_bytes, Some(16_384));
    assert_eq!(report.apps[0].cross_category_bytes, Some(0));
    assert_eq!(report.apps[0].exclusive_bytes, Some(0));
}

#[test]
fn nested_and_identical_roots_are_traversed_once() {
    let f = Fixture::new();
    let own = f.file("outer/only.bin", 22000);
    let nested = f.file("outer/cache/item.bin", 17000);
    let shared = f.file("outer/common/same.bin", 15000);
    let profile = f.profile(
        "alpha",
        &[("outer/cache", Cache), ("outer", Data), ("outer", Data)],
    );
    let other = f.profile("beta", &[("outer/common", Install)]);
    let progress = ScanProgress::default();
    let result = scan_profiles(vec![other, profile], &progress).unwrap();
    assert_eq!(result.file_count, 3);
    let snapshot = serde_json::to_value(progress.snapshot()).unwrap();
    assert_eq!(snapshot["processed_files"], 3);
    assert_eq!(snapshot["phase"], "finishing");
    assert_eq!(result.hard_link_aliases, 0);
    assert_eq!(result.allocated_bytes, Some(own + nested + shared));
    assert_eq!(result.apps[0].locations.len(), 2);
    assert_eq!(
        result.apps[0]
            .locations
            .iter()
            .find(|l| l.category == Cache)
            .unwrap()
            .allocated_bytes,
        Some(nested)
    );
    assert_eq!(result.apps[0].exclusive_bytes, Some(own + nested));
    assert_eq!(result.apps[1].exclusive_bytes, Some(0));
    assert_eq!(result.shared_bytes, Some(shared));

    let same = scan(vec![
        f.profile("alpha", &[("outer/common", Data)]),
        f.profile("beta", &[("outer/common", Data)]),
    ]);
    assert_eq!(same.file_count, 1);
    assert_eq!(same.shared_bytes, Some(shared));
    assert!(same
        .apps
        .iter()
        .all(|a| a.shared_bytes == Some(shared) && a.exclusive_bytes == Some(0)));
}

#[test]
fn cache_and_protected_contents_have_distinct_exclusive_locations() {
    let f = Fixture::new();
    let cache = f.file(".codex/cache/item.bin", 13000);
    let private = f.file(".codex/sessions/secret-do-not-list.jsonl", 22000);
    let report = scan(vec![f.profile("codex", &[(".codex", Protected)])]);
    assert_eq!(report.allocated_bytes, Some(cache + private));
    let locations = &report.apps[0].locations;
    assert!(locations
        .iter()
        .any(|l| l.category == Cache && l.allocated_bytes == Some(cache)));
    assert!(locations
        .iter()
        .any(|l| l.category == Protected && l.allocated_bytes == Some(private)));
    assert!(!serde_json::to_string(&report)
        .unwrap()
        .contains("secret-do-not-list"));
}

#[test]
fn unreadable_browser_subdirectories_mark_only_the_matching_cache_rows() {
    let f = Fixture::new();
    let private = f.file("User Data/Default/Login Data", 13_000);
    let readable = f.file("User Data/Default/Cache/visible.bin", 9_000);
    let _locks = ["Default/Cache/locked", "Profile 1/GPUCache"].map(|name| {
        let dir = f.dir(&format!("User Data/{name}"));
        f.file(&format!("User Data/{name}/hidden.bin"), 12_000);
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(dir)
            .unwrap()
    });
    let report = scan(vec![f.profile("chrome", &[("User Data", Protected)])]);
    let app = &report.apps[0];
    assert!(report.partial && app.partial);
    assert_eq!(report.allocated_bytes, Some(private + readable));
    assert_eq!(app.locations.len(), 3);
    let location = |name: &str| {
        app.locations
            .iter()
            .find(|row| row.path == f.0.join(name))
            .unwrap()
    };
    let cache = location("User Data/Default/Cache");
    assert!(cache.partial && cache.category == Cache);
    assert_eq!(cache.allocated_bytes, Some(readable));
    let gpu = location("User Data/Profile 1/GPUCache");
    assert!(gpu.partial && gpu.category == Cache);
    assert_eq!(gpu.allocated_bytes, None);
    let data = location("User Data");
    assert!(!data.partial && data.category == Protected);
    assert_eq!(data.allocated_bytes, Some(private));
}

#[test]
fn distinguishes_empty_missing_and_unreadable_locations() {
    let f = Fixture::new();
    f.dir("empty");
    let empty = scan(vec![
        f.profile("absent", &[("missing", Install)]),
        f.profile("empty", &[("empty", Cache)]),
    ]);
    assert!(!empty.partial);
    assert_eq!(empty.apps.len(), 1);
    assert_eq!(empty.allocated_bytes, Some(0));
    let visible = f.file("visible/file.bin", 7500);
    let locked = f.dir("locked");
    f.file("locked/hidden.bin", 13000);
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(locked)
        .unwrap();
    let missing = scan(vec![f.profile("locked", &[("locked", Data)])]);
    assert!(missing.partial);
    assert_eq!(missing.allocated_bytes, None);
    assert_eq!(missing.apps[0].cross_category_bytes, None);
    let mixed = scan(vec![
        f.profile("mixed", &[("locked", Data), ("visible", Install)])
    ]);
    assert!(mixed.partial && mixed.apps[0].partial);
    assert_eq!(mixed.allocated_bytes, Some(visible));
    assert!(mixed.apps[0]
        .locations
        .iter()
        .any(|l| l.partial && l.allocated_bytes.is_none()));
}

#[test]
fn redirects_unsafe_paths_and_offline_files_never_trigger_traversal() {
    let f = Fixture::new();
    for root in [
        r"C:\",
        r"relative",
        r"\\server\share\cache",
        r"\\?\C:\Users",
        r"C:\app\..\other",
        r"C:\*\cache",
        r"C:\base\file:stream",
    ] {
        assert!(!safe_root(Path::new(root)));
    }
    for attrs in [
        FILE_ATTRIBUTE_OFFLINE,
        FILE_ATTRIBUTE_RECALL_ON_OPEN,
        FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
        FILE_ATTRIBUTE_REPARSE_POINT,
    ] {
        assert!(skip_attrs(attrs));
    }
    let app = f.dir("app");
    let target = f.dir("private");
    f.file("private/secret.dat", 8000);
    let link = app.join("link");
    if let Err(error) = symlink_dir(&target, &link) {
        assert_eq!(error.raw_os_error(), Some(1314));
        return;
    }
    let report = scan(vec![
        f.profile("test", &[("app", Install), ("app/link", Data)])
    ]);
    assert!(report.partial);
    assert_eq!(report.file_count, 0);
    assert_eq!(report.allocated_bytes, None);
    fs::remove_dir(link).unwrap();
    assert!(target.join("secret.dat").exists());
}

#[test]
fn cancellation_prevents_returning_an_incomplete_ranking() {
    let progress = ScanProgress::default();
    progress.cancel();
    assert!(scan_app_space(&progress).unwrap_err().is::<ScanCancelled>());
    assert!(scan_app_space_with_hints(&progress, &["example".into()])
        .unwrap_err()
        .is::<ScanCancelled>());
    assert!(scan_profiles(Vec::new(), &progress)
        .unwrap_err()
        .is::<ScanCancelled>());
}
