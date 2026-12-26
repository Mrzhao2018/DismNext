//! Read-only package observations. No path from this inventory is accepted by
//! the cleanup planner. In particular a filename is only a version hint.
use super::package_versions::{self as versions, Version};
use super::powertoys;
use crate::duplicate_recycle::FileIdentity;
use crate::file_stamp::open_for_verification;
use crate::scan_progress::ScanProgress;
use crate::win_util::{pin_directory, FILE_ATTRIBUTE_REPARSE_POINT};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

#[derive(Serialize, Default)]
pub struct ApplicationInventory {
    pub items: Vec<Package>,
    pub partial: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    NvidiaDriver,
    NvidiaApp,
    CodexRuntime,
    CodexUpdate,
    Powertoys,
}

#[derive(Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Older,
    Current,
    Newer,
    Pending,
    Unknown,
}

#[derive(Serialize)]
pub struct Package {
    pub kind: Kind,
    pub path: PathBuf,
    pub package_version: Option<String>,
    pub installed_version: Option<String>,
    pub status: Status,
    #[serde(flatten)]
    pub usage: Usage,
}

#[derive(Default, Serialize)]
pub struct Usage {
    pub size_bytes: u64,
    pub file_count: usize,
    pub modified_unix: Option<u64>,
}

impl ApplicationInventory {
    fn add(
        &mut self,
        kind: Kind,
        path: PathBuf,
        version: Option<Version>,
        installed: Option<Version>,
        usage: Usage,
    ) {
        if usage.file_count == 0 {
            return;
        }
        let status = match (kind, version, installed) {
            (Kind::CodexUpdate, _, _) => Status::Pending,
            (_, Some(v), Some(current)) if v < current => Status::Older,
            (_, Some(v), Some(current)) if v == current => Status::Current,
            (_, Some(_), Some(_)) => Status::Newer,
            _ => Status::Unknown,
        };
        let format = |[a, b, c, d]: Version| match kind {
            Kind::NvidiaDriver => format!("{a}.{b:02}"),
            _ => format!("{a}.{b}.{c}.{d}"),
        };
        self.items.push(Package {
            kind,
            path,
            status,
            usage,
            package_version: version.map(format),
            installed_version: installed.map(format),
        });
    }
}

struct Reader<'a> {
    progress: &'a ScanProgress,
    seen: HashSet<FileIdentity>,
    report: ApplicationInventory,
}

impl Reader<'_> {
    // Missing applications are normal. Never follow a redirected profile or junction.
    fn entries(&mut self, root: &Path, mut visit: impl FnMut(&mut Self, PathBuf, bool)) {
        if self.progress.is_cancelled() {
            return;
        }
        let _pins = match pin_directory(root, false) {
            Ok(pins) => pins,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return,
            Err(_) => {
                self.report.partial = true;
                return;
            }
        };
        let Ok(entries) = fs::read_dir(root) else {
            self.report.partial = true;
            return;
        };
        for entry in entries {
            if self.progress.is_cancelled() {
                break;
            }
            let Ok(entry) = entry else {
                self.report.partial = true;
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                self.report.partial = true;
                continue;
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                self.report.partial = true;
                continue;
            }
            visit(self, entry.path(), meta.is_dir());
        }
    }

    fn count(&mut self, path: &Path, usage: &mut Usage) {
        let read = || -> io::Result<_> {
            let sharing = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
            let file = open_for_verification(path, false, 0, sharing)?;
            let meta = file.metadata()?;
            if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            Ok((FileIdentity::read(&file)?, meta))
        };
        let Ok((id, meta)) = read() else {
            self.report.partial = true;
            return;
        };
        if !self.seen.insert(id) {
            return;
        }
        self.progress.file_processed();
        usage.size_bytes = usage.size_bytes.saturating_add(meta.len());
        usage.file_count += 1;
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok());
        usage.modified_unix = usage.modified_unix.max(modified.map(|t| t.as_secs()));
    }

    fn tree(&mut self, root: &Path, depth: u8, usage: &mut Usage) {
        self.entries(root, |this, path, directory| {
            if !directory {
                this.count(&path, usage);
            } else if depth > 0 {
                this.tree(&path, depth - 1, usage);
            } else {
                this.report.partial = true;
            }
        });
    }

    // Pair only the driver or app download and its matching extracted tree.
    // Never infer versions for unrelated or orphaned extraction directories.
    fn nvidia(
        &mut self,
        root: &Path,
        kind: Kind,
        installed: Option<Version>,
        parse: fn(&str) -> Option<Version>,
    ) {
        let mut packages = BTreeMap::<String, (PathBuf, Option<Version>, Usage)>::new();
        let hash = |path: &Path| {
            let name = path.file_name()?.to_str()?;
            (name.len() == 32 && name.bytes().all(|c| c.is_ascii_hexdigit()))
                .then(|| name.to_ascii_lowercase())
        };
        self.entries(root, |this, folder, dir| {
            let Some(key) = hash(&folder).filter(|_| dir) else {
                return;
            };
            let mut usage = Usage::default();
            let mut version = None;
            this.entries(&folder, |this, path, dir| {
                if !dir {
                    this.count(&path, &mut usage);
                    version = path.file_name().and_then(|s| s.to_str()).and_then(parse);
                }
            });
            if usage.file_count != 1 {
                version = None;
            }
            packages.insert(key, (folder, version, usage));
        });
        self.entries(&root.join("post-processing"), |this, path, dir| {
            let Some(key) = hash(&path).filter(|_| dir) else {
                return;
            };
            let (_, _, usage) = packages
                .entry(key)
                .or_insert_with(|| (path.clone(), None, Usage::default()));
            this.tree(&path, 32, usage);
        });
        for (_, (folder, version, usage)) in packages {
            self.report.add(kind, folder, version, installed, usage);
        }
    }

    fn codex(&mut self, cache: &Path, installed: Option<Version>) {
        self.entries(cache, |this, folder, dir| {
            let Some(name) = folder.file_name().and_then(|s| s.to_str()).filter(|_| dir) else {
                return;
            };
            let update = name == "windows-updates";
            if !update
                && !name
                    .strip_prefix("codex-windows-runtime-framework-")
                    .is_some_and(|id| {
                        id.len() == 6 && id.bytes().all(|c| c.is_ascii_alphanumeric())
                    })
            {
                return;
            }
            this.entries(&folder, |this, path, dir| {
                let Some(name) = path.file_name().and_then(|s| s.to_str()).filter(|_| !dir) else {
                    return;
                };
                let mut usage = Usage::default();
                if update && name == "prepared.msix" {
                    this.count(&path, &mut usage);
                    this.report.add(Kind::CodexUpdate, path, None, None, usage);
                } else if !update && name.ends_with(".msix") {
                    let version = versions::runtime_package(name);
                    this.count(&path, &mut usage);
                    this.report
                        .add(Kind::CodexRuntime, path, version, installed, usage);
                }
            });
        });
    }
}

pub fn scan_application_inventory(progress: &ScanProgress) -> anyhow::Result<ApplicationInventory> {
    progress.check()?;
    let mut reader = Reader {
        progress,
        seen: HashSet::new(),
        report: ApplicationInventory::default(),
    };
    if let Some(data) = std::env::var_os("PROGRAMDATA") {
        let root = PathBuf::from(data)
            .join(r"NVIDIA Corporation\NVIDIA app\UpdateFramework\ota-artifacts");
        reader.nvidia(
            &root.join("grd"),
            Kind::NvidiaDriver,
            versions::installed_driver(),
            versions::driver_package,
        );
        reader.nvidia(
            &root.join("nvapp"),
            Kind::NvidiaApp,
            versions::installed_nvapp(),
            versions::nvapp_package,
        );
    }
    progress.check()?;
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        let cache = local.join(r"Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache");
        reader.codex(&cache, versions::installed_runtime());
        let cutoff = SystemTime::now() - powertoys::MIN_AGE;
        let (downloads, partial) = powertoys::inspect(&local, cutoff, &|| progress.is_cancelled());
        reader.report.partial |= partial;
        for pkg in downloads.into_iter().filter(|pkg| !pkg.eligible) {
            progress.check()?;
            let mut usage = Usage::default();
            reader.count(&pkg.path, &mut usage);
            reader
                .report
                .add(Kind::Powertoys, pkg.path, pkg.version, pkg.installed, usage);
        }
    }
    progress.check()?;
    reader
        .report
        .items
        .sort_by_key(|p| std::cmp::Reverse(p.usage.size_bytes));
    Ok(reader.report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_numeric_versions_and_never_promotes_staged_downloads() {
        let mut report = ApplicationInventory::default();
        let current = Some([26, 10, 0, 0]);
        for (kind, version, expected) in [
            (Kind::CodexRuntime, Some([26, 9, 0, 0]), Status::Older),
            (Kind::CodexRuntime, current, Status::Current),
            (Kind::CodexRuntime, Some([26, 11, 0, 0]), Status::Newer),
            (Kind::CodexRuntime, None, Status::Unknown),
            (Kind::CodexUpdate, Some([25, 1, 0, 0]), Status::Pending),
        ] {
            report.add(
                kind,
                PathBuf::new(),
                version,
                current,
                Usage {
                    file_count: 1,
                    ..Usage::default()
                },
            );
            assert_eq!(report.items.last().unwrap().status, expected);
        }
        let progress = ScanProgress::default();
        progress.cancel();
        assert!(scan_application_inventory(&progress).is_err());
    }

    #[test]
    fn extraction_requires_matching_id_and_hard_links_are_counted_once() {
        let progress = ScanProgress::default();
        let mut reader = Reader {
            progress: &progress,
            seen: HashSet::new(),
            report: ApplicationInventory::default(),
        };
        let root = std::env::temp_dir().join(format!("dn-inventory-{}", std::process::id()));
        let key = "a".repeat(32);
        let download = root.join(&key);
        let extracted = root.join("post-processing").join(&key);
        let orphan = root.join("post-processing").join("b".repeat(32));
        for folder in [&download, &extracted, &orphan] {
            fs::create_dir_all(folder).unwrap();
        }
        let installer =
            download.join("582.03-desktop-win10-win11-64bit-international-dch-whql.exe");
        fs::write(&installer, [1; 8]).unwrap();
        fs::hard_link(&installer, extracted.join("copy.exe")).unwrap();
        fs::write(extracted.join("data.dll"), [2; 7]).unwrap();
        fs::write(orphan.join("other.dll"), [3; 3]).unwrap();
        reader.nvidia(
            &root,
            Kind::NvidiaDriver,
            Some([582, 3, 0, 0]),
            versions::driver_package,
        );
        assert!(!reader.report.partial);
        assert_eq!(reader.report.items.len(), 2);
        let paired = &reader.report.items[0];
        assert_eq!(paired.package_version.as_deref(), Some("582.03"));
        assert_eq!(paired.status, Status::Current);
        assert_eq!((paired.usage.size_bytes, paired.usage.file_count), (15, 2));
        assert_eq!(reader.report.items[1].status, Status::Unknown);
        assert_eq!(reader.report.items[1].usage.size_bytes, 3);
        fs::remove_dir_all(root).unwrap();
    }
}
