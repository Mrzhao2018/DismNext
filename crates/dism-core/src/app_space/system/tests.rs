use super::*;
use crate::disk_allocation::AllocationScan;
use crate::scan_progress::ScanCancelled;
use std::fs;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;

struct Fixture(PathBuf);

impl Fixture {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "dn-area-{label}-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn file(&self, name: &str) -> u64 {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, [19; 12_800]).unwrap();
        let attrs = path.metadata().unwrap().file_attributes();
        AllocationScan::measure_file(&path, attrs).unwrap().0
    }

    fn link(&self, source: &str, name: &str) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::hard_link(self.0.join(source), path).unwrap();
    }

    fn scan(&self) -> Usage {
        measure_at(
            &ScanProgress::default(),
            Some(&self.0.join("Windows")),
            Some(&self.0.join("Windows/System32")),
            Some(&self.0.join("ProgramData")),
        )
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn fixed_roots_and_group_keys_do_not_expose_file_names() {
    let f = Fixture::new("groups");
    let cases = [
        (
            "winsxs",
            "components",
            "Windows/WinSxS/amd64_long_name/binary.dll",
        ),
        (
            "winsxs",
            "manifests",
            "Windows/WinSxS/Manifests/id.manifest",
        ),
        ("winsxs", "backup", "Windows/WinSxS/BACKUP/id.manifest"),
        ("winsxs", "temp", "Windows/WinSxS/Temp/PendingRenames/test"),
        ("installer", "msi", "Windows/Installer/abc.MSI"),
        ("installer", "msp", "Windows/Installer/xyz.msp"),
        (
            "installer",
            "baseline",
            "Windows/Installer/$PatchCache$/Managed/x.msi",
        ),
        ("installer", "other", "Windows/Installer/icon.ico"),
        (
            "assembly",
            "native",
            "Windows/assembly/NativeImages_v4.0.30319_64/a.dll",
        ),
        (
            "assembly",
            "gac",
            "Windows/Microsoft.NET/assembly/GAC_MSIL/asm.dll",
        ),
        ("assembly", "temp", "Windows/assembly/TMP/b.dll"),
        ("assembly", "other", "Windows/assembly/foo/c.dll"),
        (
            "drivers",
            "package",
            "Windows/System32/DriverStore/FileRepository/foo.inf_amd64_x/dir/file.sys",
        ),
        (
            "drivers",
            "other",
            "Windows/System32/DriverStore/FileRepository/record.dat",
        ),
    ];
    let mut total = 0;
    let expected = cases.map(|(id, key, name)| {
        let bytes = f.file(name);
        total += bytes;
        (id, key, bytes)
    });
    f.file("Windows/System32/drivers/current.sys");
    f.file("Windows/SoftwareDistribution/Download/misc");
    f.file("Windows/Microsoft.NET/Framework/native.dll");
    f.file("ProgramData/NVIDIA Corporation/unrelated.bin");
    let report = f.scan();
    assert!(!report.partial);
    assert_eq!(report.allocated_bytes, Some(total));
    assert_eq!(report.file_count, cases.len());
    for (id, key, bytes) in expected {
        let area = report.areas.iter().find(|area| area.id == id).unwrap();
        let rows = area.locations.iter().filter(|row| row.key == key);
        assert_eq!(
            rows.map(|row| row.allocated_bytes.unwrap()).sum::<u64>(),
            bytes
        );
    }
    let json = serde_json::to_string(&report).unwrap();
    assert!(!json.contains("amd64_long_name") && !json.contains("abc.MSI"));
}

#[test]
fn download_driver_names_are_scoped_to_known_download_roots() {
    let f = Fixture::new("downloads");
    let name = "617.14-notebook-win10-win11-64bit-international-dch-whql-g.exe";
    let driver = f.file(&format!("ProgramData/{OTA}/grd/hash/{name}"));
    let old = f.file(&format!("ProgramData/{DOWNLOADER}/hash/{name}"));
    let app = f.file(&format!("ProgramData/{OTA}/nvapp/hash/{name}"));
    let extra = f.file(&format!("ProgramData/{OTA}/grd/hash/display.exe"));
    let report = f.scan();
    let downloads = &report.areas[4];
    assert_eq!(downloads.id, "downloads");
    assert_eq!(downloads.allocated_bytes, Some(driver + old + app + extra));
    let bytes = |key: &str| {
        downloads
            .locations
            .iter()
            .filter(|row| row.key == key)
            .map(|row| row.allocated_bytes.unwrap())
            .sum::<u64>()
    };
    assert_eq!(bytes("driver_download"), driver + old);
    assert_eq!(bytes("other"), app + extra);
}

#[test]
fn package_and_area_links_are_counted_once_without_picking_a_package_owner() {
    let f = Fixture::new("links");
    let repo = "Windows/System32/DriverStore/FileRepository";
    let first = format!("{repo}/First.inf_amd64_a");
    let second = format!("{repo}/Second.inf_amd64_b");
    let empty = f.dir(&format!("{repo}/empty.inf_amd64_c"));
    let internal = f.file(&format!("{first}/one.bin"));
    f.link(&format!("{first}/one.bin"), &format!("{second}/one.bin"));
    let shared = f.file("Windows/WinSxS/file.sys");
    f.link("Windows/WinSxS/file.sys", &format!("{first}/file.sys"));
    let outside = f.file("Windows/WinSxS/unknown.sys");
    f.link("Windows/WinSxS/unknown.sys", "Windows/System32/unknown.sys");
    let report = f.scan();
    let drivers = &report.areas[3];
    assert_eq!(drivers.id, "drivers");
    assert_eq!(report.allocated_bytes, Some(internal + shared + outside));
    assert_eq!(report.shared_bytes, Some(shared + outside));
    assert_eq!((report.file_count, report.hard_link_aliases), (3, 2));
    assert_eq!(drivers.cross_category_bytes, Some(internal));
    assert_eq!(drivers.exclusive_bytes, Some(internal));
    assert_eq!(drivers.shared_bytes, Some(shared));
    for path in [f.0.join(first), f.0.join(second), empty] {
        assert!(drivers
            .locations
            .iter()
            .any(|row| row.key == "package" && row.path == path && row.allocated_bytes == Some(0)));
    }
}

#[test]
fn measurement_keeps_walking_progress_across_small_and_parallel_batches() {
    let f = Fixture::new("progress");
    let file = "Windows/WinSxS/original.dll";
    let bytes = f.file(file);
    for i in 0..256 {
        f.link(file, &format!("Windows/WinSxS/Backup/{i}.dll"));
    }
    f.dir("Windows/WinSxS/Manifests");
    let progress = ScanProgress::default();
    let report = measure_at(&progress, Some(&f.0.join("Windows")), None, None).unwrap();
    let snapshot = serde_json::to_value(progress.snapshot()).unwrap();
    assert_eq!(snapshot["phase"], "walking");
    assert_eq!(snapshot["processed_files"], 257);
    assert_eq!(report.allocated_bytes, Some(bytes));
    assert_eq!(report.areas[0].cross_category_bytes, Some(bytes));
    assert_eq!(report.hard_link_aliases, 256);
    assert!(!report.areas[0]
        .locations
        .iter()
        .any(|row| row.key == "manifests"));
}

#[test]
fn absent_unknown_zero_and_cancellation_are_distinct() {
    let f = Fixture::new("partial");
    f.dir("Windows/Installer");
    let dir = f.dir("Windows/WinSxS");
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(dir)
        .unwrap();
    let report = f.scan();
    assert_eq!(report.areas.len(), 5);
    assert!(report.partial && report.areas[0].partial);
    assert_eq!(report.areas[0].allocated_bytes, None);
    assert!(!report.areas[1].partial);
    assert_eq!(report.areas[1].allocated_bytes, Some(0));
    assert!(report.areas[2..]
        .iter()
        .all(|a| a.allocated_bytes.is_none() && !a.partial && a.locations.is_empty()));
    let progress = ScanProgress::default();
    let unknown = measure_at(&progress, None, None, None).unwrap();
    assert!(unknown.areas.iter().all(|area| area.partial));
    assert_eq!(unknown.allocated_bytes, None);
    progress.cancel();
    assert!(measure(&progress).unwrap_err().is::<ScanCancelled>());
}
