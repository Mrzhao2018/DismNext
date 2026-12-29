use super::*;
use std::path::PathBuf;

const APP: &str = "0123456789ABCDEF0123456789ABCDEF";
const OTHER: &str = "0123456789ABCDEF0123456789ABCDE0";

struct Sandbox(PathBuf);

impl Sandbox {
    fn new(label: &str) -> Self {
        let directory = std::env::temp_dir().join(format!(
            "dismnext-system-links-{}-{label}",
            std::process::id()
        ));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }

    fn path(&self, file: &str) -> String {
        self.0.join(file).to_str().unwrap().to_owned()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn nested_names_are_rejected() {
    assert!(valid_user("S-1-5-18"));
    assert!(valid_code("0123456789ABCDEF0123456789ABCDEF"));
    for key in [r"S-1-5-18\Products", "S-1-", "S-1-5-..", "S-1-5--21"] {
        assert!(!valid_user(key));
    }
    assert!(!valid_code(r"0123456789ABCDEF0123456789ABCDE\"));
}

#[test]
fn attribution_uses_existing_top_level_packages_and_exact_paths_only() {
    let dir = Sandbox::new("paths");
    fs::write(dir.0.join("a.msi"), b"123").unwrap();
    fs::hard_link(dir.0.join("a.msi"), dir.0.join("alias.msi")).unwrap();
    fs::write(dir.0.join("x.MSP"), b"12345").unwrap();
    fs::write(dir.0.join("unlinked.msi"), b"unmatched").unwrap();
    fs::write(dir.0.join("note.txt"), b"note").unwrap();
    fs::create_dir(dir.0.join("nested.msi")).unwrap();
    fs::write(dir.0.join(r"nested.msi\other.msi"), b"other").unwrap();
    let report = inspect_at(&dir.0, &ScanProgress::default(), |index, _| {
        let file = index.lookup(&dir.path("A.MSI"), ".msi").unwrap();
        let alias = index.lookup(&dir.path("alias.msi"), ".msi").unwrap();
        assert!(file == alias);
        index.claim(file, APP, Some("Editor"));
        index.claim(alias, &APP.to_ascii_lowercase(), Some("Editor"));
        let patch = index.lookup(&dir.path("x.msp"), ".msp");
        index.patch([patch, patch, None], APP, Some("Editor"));
        assert!(index.lookup(&dir.path("x.msp"), ".msi").is_none());
        for value in [
            "a.msi".to_owned(),
            dir.path("missing.msi"),
            dir.path(r"nested.msi\other.msi"),
            dir.path(r"nested.msi\..\a.msi"),
            r"\\server\share\a.msi".to_owned(),
            r"%SystemRoot%\Installer\a.msi".to_owned(),
            format!("{};{}", dir.path("a.msi"), dir.path("alias.msi")),
        ] {
            assert!(index.lookup(&value, ".msi").is_none());
        }
        Ok(())
    })
    .unwrap();
    assert!(!report.partial);
    assert_eq!(
        (
            report.package_count,
            report.linked_count,
            report.conflict_count
        ),
        (3, 2, 0)
    );
    assert_eq!(report.products.len(), 1);
    assert_eq!(report.products[0].name, "Editor");
    assert_eq!(report.products[0].package_count, 2);
    assert_eq!(report.products[0].logical_bytes, 8);
    let json = serde_json::to_string(&report).unwrap();
    assert!(
        !json.contains(APP) && !json.contains("a.msi") && !json.contains("dismnext-system-links")
    );
}

#[test]
fn ambiguous_patch_or_owner_cannot_contribute_to_a_product() {
    let dir = Sandbox::new("conflict");
    for leaf in ["shared.msp", "one.msp", "two.msp", "clash.msi", "anon.msi"] {
        fs::write(dir.0.join(leaf), b"1").unwrap();
    }
    let report = inspect_at(&dir.0, &ScanProgress::default(), |index, _| {
        let shared = index.lookup(&dir.path("shared.msp"), ".msp");
        index.patch([None, shared, None], APP, Some("Editor"));
        index.patch([shared, None, None], OTHER, Some("Editor"));
        let a = index.lookup(&dir.path("one.msp"), ".msp");
        let b = index.lookup(&dir.path("two.msp"), ".msp");
        index.patch([a, None, b], APP, Some("Editor"));
        let clash = index.lookup(&dir.path("clash.msi"), ".msi").unwrap();
        index.claim(clash, APP, Some("Editor"));
        index.claim(clash, APP, Some("Writer"));
        let hidden = index.lookup(&dir.path("anon.msi"), ".msi").unwrap();
        for name in [r"C:\private\example", APP, "S-1-5-18", "A\nB", " "] {
            assert!(display_name(name).is_none());
            index.claim(hidden, APP, display_name(name));
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(
        (
            report.package_count,
            report.linked_count,
            report.conflict_count
        ),
        (5, 0, 4)
    );
    assert!(report.products.is_empty());
}

#[test]
fn top_products_preserve_totals_and_incomplete_flag() {
    let dir = Sandbox::new("limit");
    for n in 1..=32 {
        fs::write(dir.0.join(format!("{n}.msi")), vec![0; n]).unwrap();
    }
    let report = inspect_at(&dir.0, &ScanProgress::default(), |index, _| {
        for n in 1..=32 {
            let id = index
                .lookup(&dir.path(&format!("{n}.msi")), ".msi")
                .unwrap();
            index.claim(id, &format!("{n:032X}"), Some(&format!("Editor {n}")));
        }
        index.partial = true;
        Ok(())
    })
    .unwrap();
    assert!(report.partial);
    assert_eq!((report.package_count, report.linked_count), (32, 32));
    assert_eq!(report.products.len(), 30);
    assert_eq!(report.products[0].name, "Editor 32");
    assert_eq!(report.products[29].logical_bytes, 3);
}

#[test]
fn cancellation_and_missing_root_do_not_trigger_external_lookup() {
    let dir = Sandbox::new("partial");
    let progress = ScanProgress::default();
    let report = inspect_at(&dir.0.join("missing"), &progress, |_, _| panic!()).unwrap();
    assert!(report.partial && report.package_count == 0);
    fs::write(dir.0.join("a.msi"), b"1").unwrap();
    let cancelled = inspect_at(&dir.0, &progress, |_, progress| {
        progress.cancel();
        Ok(())
    })
    .unwrap_err();
    assert!(cancelled.is::<crate::scan_progress::ScanCancelled>());
    assert!(inspect_at(&dir.0, &progress, |_, _| panic!()).is_err());
}
