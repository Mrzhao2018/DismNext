//! Per-root allocations and their contribution to the whole inventory.
//! Callers supply disjoint paths in a stable order. NTFS links may cross roots.
use crate::disk_allocation::{AllocationScan, FileAllocation};
use crate::duplicate_recycle::FileIdentity;
use crate::scan_progress::ScanProgress;
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, FILE_ATTRIBUTE_REPARSE_POINT,
};
use anyhow::Result;
use rayon::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub(super) struct Usage {
    pub allocated_bytes: Option<u64>,
    pub accounted_bytes: Option<u64>,
    pub exclusive_bytes: Option<u64>,
    pub partial: bool,
}

#[derive(Default)]
pub(super) struct Measurement {
    seen: HashSet<FileIdentity>,
    pub file_count: usize,
    pub hard_link_aliases: usize,
}

struct LinkGroup {
    bytes: u64,
    expected: u32,
    observed: u32,
    changed: bool,
}

#[derive(Default)]
struct Row {
    single_bytes: u64,
    single_count: usize,
    links: HashMap<FileIdentity, LinkGroup>,
    partial: bool,
}

impl Row {
    fn record(&mut self, allocation: FileAllocation) {
        let Some(id) = allocation.linked else {
            self.single_count += 1;
            self.single_bytes += allocation.bytes;
            return;
        };
        let group = self.links.entry(id).or_insert(LinkGroup {
            bytes: allocation.bytes,
            expected: allocation.link_count,
            observed: 0,
            changed: false,
        });
        group.observed += 1;
        if group.bytes != allocation.bytes
            || group.expected != allocation.link_count
            || group.observed > group.expected
        {
            group.changed = true;
            self.partial = true;
        }
    }

    fn flush(&mut self, batch: &mut Vec<(PathBuf, u32)>, progress: &ScanProgress) -> Result<()> {
        let measured = batch
            .par_iter()
            .with_min_len(128)
            .map(|(path, attrs)| {
                progress.check()?;
                let allocation = AllocationScan::measure_file_with_links(path, *attrs);
                progress.file_processed();
                Ok(allocation)
            })
            .collect::<Result<Vec<_>>>()?;
        batch.clear();
        for entry in measured {
            if let Some(allocation) = entry {
                self.record(allocation);
            } else {
                self.partial = true;
            }
        }
        Ok(())
    }

    fn finish(self, all: &mut Measurement) -> Usage {
        let known = !self.partial || self.single_count > 0 || !self.links.is_empty();
        let mut allocated = self.single_bytes;
        let mut accounted = self.single_bytes;
        let mut exclusive = self.single_bytes;
        all.file_count += self.single_count;
        for (id, group) in self.links {
            allocated += group.bytes;
            let first = all.seen.insert(id);
            all.hard_link_aliases += group.observed as usize - usize::from(first);
            if first {
                accounted += group.bytes;
                all.file_count += 1;
                // Other links may be outside the scan or hidden by permissions.
                // Only attribute the bytes when this root owns every link.
                if !group.changed && group.observed == group.expected {
                    exclusive += group.bytes;
                }
            }
        }
        Usage {
            allocated_bytes: known.then_some(allocated),
            accounted_bytes: known.then_some(accounted),
            exclusive_bytes: known.then_some(exclusive),
            partial: self.partial,
        }
    }
}

impl Measurement {
    pub(super) fn measure(&mut self, root: &Path, progress: &ScanProgress) -> Result<Usage> {
        progress.check()?;
        let unavailable = Usage {
            partial: true,
            ..Usage::default()
        };
        // Do not request directory listing rights on ancestors. A registered
        // package can be readable even when WindowsApps cannot be enumerated.
        if !is_local_drive_path(root)
            || root.file_name().is_none()
            || root.components().any(|part| part == Component::ParentDir)
            || has_reparse_point_in_ancestors(root, false)
        {
            return Ok(unavailable);
        }
        let Ok(meta) = root.symlink_metadata() else {
            return Ok(unavailable);
        };
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || AllocationScan::require_ntfs(root).is_err()
        {
            return Ok(unavailable);
        }

        let mut row = Row::default();
        let mut batch = Vec::new();
        let mut dirs = Vec::new();
        if meta.is_file() {
            batch.push((root.to_path_buf(), meta.file_attributes()));
        } else if meta.is_dir() {
            dirs.push(root.to_path_buf());
        } else {
            return Ok(unavailable);
        }
        while let Some(dir) = dirs.pop() {
            progress.check()?;
            let Ok(entries) = fs::read_dir(dir) else {
                row.partial = true;
                continue;
            };
            for entry in entries {
                progress.check()?;
                let Ok(entry) = entry else {
                    row.partial = true;
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
                    row.partial = true;
                    continue;
                };
                // Inspect the directory entry before opening any child. This
                // also rejects junctions that are not ordinary symbolic links.
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    row.partial = true;
                } else if meta.is_dir() {
                    dirs.push(entry.path());
                } else if meta.is_file() {
                    batch.push((entry.path(), meta.file_attributes()));
                    if batch.len() == 512 {
                        row.flush(&mut batch, progress)?;
                    }
                }
            }
        }
        if !batch.is_empty() {
            row.flush(&mut batch, progress)?;
        }
        progress.check()?;
        Ok(row.finish(self))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::fs::{symlink_dir, OpenOptionsExt};
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;

    fn sample() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("dn-appx-{}-{nonce:x}", std::process::id()));
        fs::create_dir(&root).unwrap();
        root
    }

    fn write_file(path: &Path) -> u64 {
        fs::write(path, [7; 12_345]).unwrap();
        let bytes = AllocationScan::measure_file(path, path.metadata().unwrap().file_attributes())
            .unwrap()
            .0;
        assert!(bytes > 0);
        bytes
    }

    #[test]
    fn exclusive_counts_internal_links_but_not_unscanned_or_cross_version_links() {
        let root = sample();
        let current = root.join("current");
        let old = root.join("old");
        fs::create_dir_all(current.join("sub")).unwrap();
        fs::create_dir(&old).unwrap();
        let single = write_file(&current.join("private"));
        let local = write_file(&current.join("local"));
        fs::hard_link(current.join("local"), current.join("sub/alias")).unwrap();
        let shared = write_file(&current.join("shared"));
        fs::hard_link(current.join("shared"), old.join("shared")).unwrap();
        let external = write_file(&old.join("shared-outside"));
        fs::hard_link(old.join("shared-outside"), root.join("unscanned")).unwrap();

        let progress = ScanProgress::default();
        let mut all = Measurement::default();
        let a = all.measure(&current, &progress).unwrap();
        let b = all.measure(&old, &progress).unwrap();
        assert!(!a.partial && !b.partial);
        assert_eq!(a.allocated_bytes, Some(single + local + shared));
        assert_eq!(a.accounted_bytes, a.allocated_bytes);
        assert_eq!(a.exclusive_bytes, Some(single + local));
        assert_eq!(b.allocated_bytes, Some(shared + external));
        assert_eq!(b.accounted_bytes, Some(external));
        assert_eq!(b.exclusive_bytes, Some(0));
        assert_eq!(all.file_count, 4);
        assert_eq!(all.hard_link_aliases, 2);

        let mut reversed = Measurement::default();
        let first = reversed.measure(&old, &progress).unwrap();
        let second = reversed.measure(&current, &progress).unwrap();
        assert_eq!(first.accounted_bytes, b.allocated_bytes);
        assert_eq!(second.accounted_bytes, Some(single + local));
        assert_eq!(first.exclusive_bytes, b.exclusive_bytes);
        assert_eq!(second.exclusive_bytes, a.exclusive_bytes);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn files_empty_directories_unknown_and_cancelled_scans_are_distinct() {
        let root = sample();
        let progress = ScanProgress::default();
        let mut all = Measurement::default();
        let empty = all.measure(&root, &progress).unwrap();
        assert!(!empty.partial);
        assert_eq!(empty.allocated_bytes, Some(0));
        let package = root.join("pending.msix");
        let missing = all.measure(&package, &progress).unwrap();
        assert!(missing.partial);
        assert_eq!(missing.allocated_bytes, None);
        assert_eq!(missing.accounted_bytes, None);
        assert_eq!(missing.exclusive_bytes, None);
        let bytes = write_file(&package);
        let file = all.measure(&package, &progress).unwrap();
        assert_eq!(file.allocated_bytes, Some(bytes));
        assert_eq!(file.exclusive_bytes, Some(bytes));
        assert_eq!(all.file_count, 1);
        progress.cancel();
        assert!(all
            .measure(&root, &progress)
            .unwrap_err()
            .is::<crate::scan_progress::ScanCancelled>());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn inaccessible_directory_does_not_hide_other_measured_files() {
        let root = sample();
        let locked = root.join("locked");
        fs::create_dir(&locked).unwrap();
        let bytes = write_file(&root.join("visible"));
        write_file(&locked.join("hidden"));
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&locked)
            .unwrap();
        let progress = ScanProgress::default();
        let mut all = Measurement::default();
        let missing = all.measure(&locked, &progress).unwrap();
        let result = all.measure(&root, &progress).unwrap();
        drop(handle);
        fs::remove_dir_all(root).unwrap();
        assert!(missing.partial && result.partial);
        assert_eq!(missing.allocated_bytes, None);
        assert_eq!(result.allocated_bytes, Some(bytes));
        assert_eq!(all.file_count, 1);
    }

    #[test]
    fn skips_reparse_points_in_the_root_and_its_descendants() {
        let root = sample();
        let package = root.join("package");
        let target = root.join("other");
        let link = package.join("link");
        fs::create_dir(&package).unwrap();
        fs::create_dir(&target).unwrap();
        write_file(&target.join("file"));
        if let Err(error) = symlink_dir(&target, &link) {
            fs::remove_dir_all(root).unwrap();
            assert_eq!(error.raw_os_error(), Some(1314));
            return;
        }
        let progress = ScanProgress::default();
        let mut all = Measurement::default();
        for path in [&package, &link, &link.join("file")] {
            let result = all.measure(path, &progress).unwrap();
            assert!(result.partial);
            assert_eq!(result.allocated_bytes, None);
        }
        assert_eq!(all.file_count, 0);
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
