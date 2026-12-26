//! Read-only development component inventory. Uninstall commands and estimated
//! registry sizes deliberately do not cross this API boundary.
mod dotnet_cuda;
mod sdk_python;

use crate::disk_allocation::AllocationScan;
use crate::duplicate_recycle::FileIdentity;
use crate::scan_progress::{ScanPhase, ScanProgress};
use crate::uninstaller::{refresh_win32_apps, Win32AppInfo};
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, normalize_win_path,
    FILE_ATTRIBUTE_REPARSE_POINT,
};
use anyhow::Result;
use rayon::prelude::*;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    WindowsSdk,
    Python,
    DotnetSdk,
    DotnetRuntime,
    DesktopRuntime,
    AspnetRuntime,
    Cuda,
    Cudnn,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::WindowsSdk => "Windows SDK",
            Self::Python => "Python",
            Self::DotnetSdk => ".NET SDK",
            Self::DotnetRuntime => ".NET Runtime",
            Self::DesktopRuntime => ".NET Desktop Runtime",
            Self::AspnetRuntime => "ASP.NET Core Runtime",
            Self::Cuda => "CUDA Toolkit",
            Self::Cudnn => "cuDNN",
        }
    }
}

struct Candidate {
    kind: Kind,
    version: String,
    arch: String,
    paths: Vec<PathBuf>,
    app_ids: Vec<String>,
    managed_by_vs: bool,
}

#[derive(Debug, Serialize)]
pub struct Registration {
    pub id: String,
    pub display_name: String,
}

#[derive(Debug, Serialize)]
pub struct DeveloperComponent {
    pub kind: Kind,
    pub version: String,
    pub arch: String,
    pub paths: Vec<PathBuf>,
    pub apps: Vec<Registration>,
    pub managed_by_vs: bool,
    pub allocated_bytes: Option<u64>,
    /// Contribution to the global total, with shared files counted on the first row only.
    pub accounted_bytes: Option<u64>,
    pub file_count: usize,
    pub partial: bool,
    pub newer_version: Option<String>,
}

#[derive(Default, Debug, Serialize)]
pub struct ComponentReport {
    pub items: Vec<DeveloperComponent>,
    pub allocated_bytes: Option<u64>,
    pub file_count: usize,
    pub hard_link_aliases: usize,
    pub partial: bool,
}

fn real_dir(path: &Path) -> bool {
    is_local_drive_path(path)
        && path.file_name().is_some()
        && !path.components().any(|c| c == Component::ParentDir)
        && !has_reparse_point_in_ancestors(path, true)
        && path
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

fn real_file(path: &Path) -> bool {
    path.parent().is_some_and(real_dir)
        && path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

// Product versions are compared only within one component kind and ABI.
// Do not rank preview builds or registry-only records as installed upgrades.
fn numeric_version(text: &str) -> Option<[u32; 4]> {
    let mut key = [0; 4];
    for (i, field) in text.split('.').enumerate() {
        if field.is_empty() || !field.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        *key.get_mut(i)? = field.parse().ok()?;
    }
    Some(key)
}

fn mark_versions(items: &mut [DeveloperComponent]) {
    // The measured rows are already in descending numeric version order.
    let mut newest = HashMap::new();
    for item in items {
        if item.paths.is_empty() || (item.arch.is_empty() && item.kind == Kind::Python) {
            continue;
        }
        let Some(version) = numeric_version(&item.version) else {
            continue;
        };
        let (latest, text) = newest
            .entry((item.kind, item.arch.clone()))
            .or_insert_with(|| (version, item.version.clone()));
        if version < *latest {
            item.newer_version = Some(text.clone());
        }
    }
}

#[derive(Default)]
struct Measurement {
    bytes: Option<u64>,
    links: HashSet<FileIdentity>,
}

impl Measurement {
    fn record(&mut self, size: u64, link: Option<FileIdentity>) -> bool {
        if link.is_some_and(|id| !self.links.insert(id)) {
            return false;
        }
        *self.bytes.get_or_insert(0) += size;
        true
    }
}

#[derive(Default)]
struct Inventory {
    report: ComponentReport,
    total: Measurement,
    roots: Vec<PathBuf>,
}

impl Inventory {
    // Bound both the number of retained paths and concurrent NTFS queries.
    // Accumulate in input order so the same component owns a shared file on
    // every scan, regardless of how long individual queries take.
    fn measure_batch(
        &mut self,
        files: &mut Vec<(PathBuf, u32)>,
        item: &mut DeveloperComponent,
        row: &mut Measurement,
        progress: &ScanProgress,
    ) -> Result<()> {
        let values = files
            .par_iter()
            .with_min_len(128)
            .map(|(path, attrs)| {
                progress.check()?;
                let result = AllocationScan::measure_file(path, *attrs);
                progress.file_processed();
                Ok(result)
            })
            .collect::<Result<Vec<_>>>()?;
        files.clear();
        for value in values {
            let Some((size, link)) = value else {
                item.partial = true;
                continue;
            };
            if row.record(size, link) {
                item.file_count += 1;
            }
            if self.total.record(size, link) {
                self.report.file_count += 1;
            } else {
                self.report.hard_link_aliases += 1;
            }
        }
        Ok(())
    }

    fn measure(
        &mut self,
        item: &mut DeveloperComponent,
        paths: Vec<PathBuf>,
        progress: &ScanProgress,
    ) -> Result<()> {
        // Component totals are independent. The headline counts a shared file
        // once even if two separately installed products link to it.
        let mut row = Measurement::default();
        let mut batch = Vec::with_capacity(512);
        let previous_total = self.total.bytes.unwrap_or_default();
        for path in paths {
            progress.check()?;
            if !real_dir(&path) {
                item.partial = true;
                continue;
            }
            let Ok(real) = path.canonicalize() else {
                item.partial = true;
                continue;
            };
            let key = normalize_win_path(&real);
            if self
                .roots
                .iter()
                .any(|seen| key.starts_with(seen) || seen.starts_with(&key))
            {
                item.partial = true;
                continue;
            }
            self.roots.push(key);
            item.paths.push(path);
            if AllocationScan::require_ntfs(&real).is_err() {
                item.partial = true;
                continue;
            }
            let mut walker = WalkDir::new(&real)
                .follow_links(false)
                .follow_root_links(false)
                .into_iter();
            let before = item.file_count;
            while let Some(entry) = walker.next() {
                progress.check()?;
                let Ok(entry) = entry else {
                    item.partial = true;
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
                    if entry.file_type().is_dir() {
                        walker.skip_current_dir();
                    }
                    item.partial = true;
                    continue;
                };
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                    || entry.path_is_symlink()
                {
                    if entry.file_type().is_dir() {
                        walker.skip_current_dir();
                    }
                    item.partial = true;
                    continue;
                }
                if !meta.is_file() {
                    continue;
                }
                batch.push((entry.into_path(), meta.file_attributes()));
                if batch.len() == 512 {
                    self.measure_batch(&mut batch, item, &mut row, progress)?;
                }
            }
            self.measure_batch(&mut batch, item, &mut row, progress)?;
            if item.file_count == before && !item.partial {
                row.bytes.get_or_insert(0);
                self.total.bytes.get_or_insert(0);
            }
        }
        item.allocated_bytes = row.bytes;
        item.accounted_bytes = row
            .bytes
            .map(|_| self.total.bytes.unwrap_or_default() - previous_total);
        Ok(())
    }
}

fn inventory(
    mut candidates: Vec<Candidate>,
    apps: &[Win32AppInfo],
    progress: &ScanProgress,
) -> Result<ComponentReport> {
    let by_id: HashMap<_, _> = apps.iter().map(|a| (a.id.as_str(), a)).collect();
    let mut scan = Inventory::default();
    candidates.sort_by_cached_key(|c| {
        (
            c.kind,
            c.arch.clone(),
            Reverse(numeric_version(&c.version)),
            c.version.clone(),
        )
    });
    for mut c in candidates {
        progress.check()?;
        c.app_ids.sort();
        c.app_ids.dedup();
        c.paths.sort_by_cached_key(|p| p.components().count());
        c.paths.dedup();
        let mut item = DeveloperComponent {
            kind: c.kind,
            version: c.version,
            arch: c.arch,
            paths: Vec::new(),
            apps: c
                .app_ids
                .into_iter()
                .filter_map(|id| {
                    let app = by_id.get(id.as_str())?;
                    Some(Registration {
                        id,
                        display_name: app.display_name.clone(),
                    })
                })
                .collect(),
            managed_by_vs: c.managed_by_vs,
            allocated_bytes: None,
            accounted_bytes: None,
            file_count: 0,
            partial: false,
            newer_version: None,
        };
        scan.measure(&mut item, c.paths, progress)?;
        scan.report.partial |= item.partial || item.allocated_bytes.is_none();
        scan.report.items.push(item);
    }
    progress.check()?;
    progress.set_phase(ScanPhase::Finishing, None);
    scan.report.allocated_bytes = scan.total.bytes;
    mark_versions(&mut scan.report.items);
    Ok(scan.report)
}

pub fn scan_developer_components(progress: &ScanProgress) -> Result<ComponentReport> {
    progress.check()?;
    let apps = refresh_win32_apps();
    let mut candidates = Vec::new();
    progress.check()?;
    sdk_python::discover(&apps, &mut candidates);
    progress.check()?;
    dotnet_cuda::discover(&apps, &mut candidates);
    inventory(candidates, &apps, progress)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn row(kind: Kind, version: &str, arch: &str, paths: &[&Path]) -> Candidate {
        Candidate {
            kind,
            version: version.into(),
            arch: arch.into(),
            paths: paths.iter().map(|p| p.to_path_buf()).collect(),
            app_ids: Vec::new(),
            managed_by_vs: false,
        }
    }

    struct Sample(PathBuf);
    impl Sample {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir()
                .join(format!("dn-components-{}-{nonce:x}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn directory(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir(&path).unwrap();
            path
        }
    }
    impl Drop for Sample {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn totals_deduplicate_version_roots_and_cross_component_hard_links() {
        let base = Sample::new();
        let left = base.directory("10");
        let right = base.directory("9");
        fs::create_dir(left.join("part")).unwrap();
        let original = left.join("part/data");
        fs::write(&original, vec![7; 12345]).unwrap();
        fs::hard_link(&original, left.join("local_alias")).unwrap();
        fs::hard_link(&original, right.join("other_alias")).unwrap();
        let rows = vec![
            row(Kind::Python, "3.9.2", "x64", &[&right]),
            row(Kind::Python, "3.10.0", "x64", &[&left, &left]),
        ];
        let report = inventory(rows, &[], &ScanProgress::default()).unwrap();
        assert!(!report.partial);
        assert_eq!(report.items.len(), 2);
        assert_eq!(report.items[0].paths.len(), 1);
        assert_eq!(report.items[1].newer_version.as_deref(), Some("3.10.0"));
        assert_eq!(report.hard_link_aliases, 2);
        assert_eq!(report.file_count, 1);
        assert!(report.allocated_bytes.unwrap() > 0);
        assert!(report
            .items
            .iter()
            .all(|row| row.allocated_bytes == report.allocated_bytes));
        assert_eq!(report.items[0].accounted_bytes, report.allocated_bytes);
        assert_eq!(report.items[1].accounted_bytes, Some(0));
        assert_eq!(fs::read(&original).unwrap().len(), 12345);
    }

    #[test]
    fn does_not_rank_other_abis_previews_and_missing_registrations_as_upgrades() {
        let base = Sample::new();
        let x64 = base.directory("x64");
        let x86 = base.directory("x86");
        let preview = base.directory("preview");
        let desktop = base.directory("desktop");
        let rows = vec![
            row(Kind::DotnetRuntime, "7.0.1", "x64", &[&x64]),
            row(Kind::DotnetRuntime, "8.0.0", "x86", &[&x86]),
            row(Kind::DotnetRuntime, "9.0.0-preview.1", "x64", &[&preview]),
            row(Kind::DesktopRuntime, "8.0.1", "x64", &[&desktop]),
            row(Kind::DotnetRuntime, "10.0.0", "x64", &[]),
        ];
        let report = inventory(rows, &[], &ScanProgress::default()).unwrap();
        assert!(report.items.iter().all(|r| r.newer_version.is_none()));
        assert!(report.partial);
        assert_eq!(report.allocated_bytes, Some(0));
        assert_eq!(
            report
                .items
                .iter()
                .filter(|i| i.allocated_bytes.is_none())
                .count(),
            1
        );
    }

    #[test]
    fn unknown_footprint_is_not_zero_and_cancelled_scans_never_return_partial_data() {
        let progress = ScanProgress::default();
        let rows = vec![row(Kind::Cuda, "12.8", "", &[Path::new("relative")])];
        let report = inventory(rows, &[], &progress).unwrap();
        assert_eq!(report.allocated_bytes, None);
        assert!(report.items[0].paths.is_empty());
        assert!(report.partial);
        progress.cancel();
        assert!(scan_developer_components(&progress)
            .unwrap_err()
            .is::<crate::scan_progress::ScanCancelled>());
    }
}
