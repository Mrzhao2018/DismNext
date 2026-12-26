use super::{analyze_inner, check_scan, DiskAnalysisReport, ScanProgress};
use crate::win_util::{has_reparse_point_in_ancestors, normalize_win_path};
use anyhow::{ensure, Result};
use std::path::{Path, PathBuf};

const LARGE_FILE_BYTES: u64 = 100 * 1024 * 1024;

/// Unpruned logical sizes from the same walk that produced the display report.
/// Paths are relative to the scan root. The order of entries is unspecified.
#[derive(Debug, Default)]
pub struct DiskCapture {
    /// All subdirectories, including empty ones, with their recursive logical sizes.
    pub directories: Vec<(String, u64)>,
    /// Files of at least 100 MiB with their logical sizes and creation times (FILETIME).
    pub large_files: Vec<(String, u64, u64)>,
    /// Entries whose metadata or directory listing could not be read.
    pub unreadable: usize,
}

impl DiskCapture {
    pub(super) fn merge(&mut self, other: Self) {
        // Reuse the larger allocation on deep branches instead of copying every
        // descendant into a fresh vector at each level.
        fn merge_vec<T>(dest: &mut Vec<T>, mut source: Vec<T>) {
            if source.len() > dest.len() {
                std::mem::swap(dest, &mut source);
            }
            dest.append(&mut source);
        }
        merge_vec(&mut self.directories, other.directories);
        merge_vec(&mut self.large_files, other.large_files);
        self.unreadable += other.unreadable;
    }
}

pub(super) struct CapturePlan<'a> {
    pub(super) root: &'a Path,
    pub(super) min_size: u64,
    history: PathBuf,
}

impl CapturePlan<'_> {
    pub(super) fn relative(&self, path: &Path) -> Result<String> {
        Ok(path
            .strip_prefix(self.root)?
            .to_string_lossy()
            .replace('/', "\\"))
    }

    pub(super) fn excludes(&self, path: &Path) -> bool {
        path.file_name()
            .zip(self.history.file_name())
            .is_some_and(|(name, history)| {
                name.eq_ignore_ascii_case(history) && normalize_win_path(path) == self.history
            })
    }
}

/// Analyze a directory and capture its contents for comparison without counting
/// DismNext's own history. Display limits apply only to the returned report.
pub fn analyze_with_capture(
    root: &Path,
    max_depth: usize,
    measure_allocation: bool,
    progress: Option<&ScanProgress>,
) -> Result<(DiskAnalysisReport, DiskCapture)> {
    check_scan(progress)?;
    ensure!(
        !has_reparse_point_in_ancestors(root, false),
        "Cannot verify scan root ancestors: {}",
        root.display()
    );
    let plan = CapturePlan {
        root,
        min_size: LARGE_FILE_BYTES,
        history: normalize_win_path(&crate::disk_history::directory()),
    };
    analyze_inner(root, max_depth, measure_allocation, progress, Some(&plan))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diskmap::{analyze_path, MAX_CHILDREN_PER_NODE, MAX_LARGEST_FILES};
    use crate::scan_progress::ScanCancelled;
    use std::fs;
    use std::os::windows::fs::{symlink_dir, MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;

    fn temp_root(label: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("dismnext-capture-{label}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        path
    }

    #[test]
    fn capture_includes_pruned_empty_and_deep_directories() {
        let root = temp_root("directories");
        let deep = root.join(r"nested\deeper\leaf");
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("deep.txt"), b"deep").unwrap();
        fs::write(root.join(r"nested\other.txt"), b"other").unwrap();
        for index in 0..=MAX_CHILDREN_PER_NODE {
            fs::create_dir(root.join(format!("empty-{index}"))).unwrap();
        }

        let (report, records) = analyze_with_capture(&root, 1, true, None).unwrap();
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(report.tree.children.len(), MAX_CHILDREN_PER_NODE);
        assert!(report.tree.children[0].children.is_empty());
        assert_eq!(report.total_dirs, MAX_CHILDREN_PER_NODE + 4);
        assert!(report.allocation.is_some());
        assert_eq!(records.directories.len(), report.total_dirs);
        assert_eq!(records.unreadable, 0);
        assert!(records.large_files.is_empty());
        let sizes: std::collections::HashMap<_, _> = records.directories.into_iter().collect();
        for index in 0..=MAX_CHILDREN_PER_NODE {
            assert_eq!(sizes[&format!("empty-{index}")], 0);
        }
        assert_eq!(sizes["nested"], 9);
        assert_eq!(sizes[r"nested\deeper"], 4);
        assert_eq!(sizes[r"nested\deeper\leaf"], 4);
    }

    #[test]
    fn records_all_files_at_the_threshold_even_beyond_the_hidden_top_hundred() {
        let root = temp_root("files");
        let hidden = root.join(r"a\b");
        fs::create_dir_all(&hidden).unwrap();
        for index in 0..=MAX_LARGEST_FILES {
            fs::write(hidden.join(format!("{index}.bin")), b"ab").unwrap();
        }
        fs::write(root.join("small.bin"), b"a").unwrap();
        fs::write(root.join("large.bin"), b"abc").unwrap();
        let created = fs::metadata(hidden.join("0.bin")).unwrap().creation_time();
        let progress = ScanProgress::default();
        let plan = CapturePlan {
            root: &root,
            min_size: 2,
            history: root.join("unused"),
        };
        let (report, records) =
            analyze_inner(&root, 1, false, Some(&progress), Some(&plan)).unwrap();
        fs::remove_dir_all(&root).unwrap();
        let counters = serde_json::to_value(progress.snapshot()).unwrap();
        assert_eq!(counters["processed_files"], MAX_LARGEST_FILES + 3);
        assert_eq!(counters["phase"], "finishing");
        assert_eq!(report.largest_files.len(), MAX_LARGEST_FILES);
        assert_eq!(records.large_files.len(), MAX_LARGEST_FILES + 2);
        assert!(records
            .large_files
            .contains(&(r"a\b\0.bin".to_string(), 2, created)));
        assert!(records
            .large_files
            .iter()
            .any(|(path, size, _)| path == "large.bin" && *size == 3));
        assert!(records.large_files.iter().all(|(_, size, _)| *size >= 2));
    }

    #[test]
    fn excludes_only_the_configured_history_from_capture_scans() {
        let root = temp_root("history");
        for parent in ["own", "other"] {
            let dir = root.join(parent).join("Disk-History");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("entry"), b"123").unwrap();
        }
        let plan = CapturePlan {
            root: &root,
            min_size: 1,
            history: normalize_win_path(&root.join("OWN/disk-history")),
        };
        let ordinary = analyze_path(&root, 1).unwrap();
        let (report, records) = analyze_inner(&root, 1, false, None, Some(&plan)).unwrap();
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(ordinary.total_bytes, 6);
        assert_eq!(report.total_bytes, 3);
        assert_eq!(report.total_dirs, 3);
        assert_eq!(records.directories.len(), 3);
        assert_eq!(records.large_files.len(), 1);
        assert_eq!(records.large_files[0].0, r"other\Disk-History\entry");
    }

    #[test]
    fn capture_rejects_missing_and_file_roots_and_honors_cancellation() {
        let root = temp_root("invalid");
        let path = root.join("file");
        assert!(analyze_with_capture(&path, 1, false, None).is_err());
        fs::write(&path, b"abc").unwrap();
        assert!(analyze_with_capture(&path, 1, false, None).is_err());
        assert_eq!(analyze_path(&path, 1).unwrap().total_bytes, 3);
        let progress = ScanProgress::default();
        progress.cancel();
        let error = analyze_with_capture(&root, 1, false, Some(&progress)).unwrap_err();
        fs::remove_dir_all(&root).unwrap();
        assert!(error.is::<ScanCancelled>());
    }

    #[test]
    fn unreadable_root_is_an_error_but_an_unreadable_subdirectory_is_counted() {
        let root = temp_root("unreadable");
        let locked = root.join("locked");
        fs::create_dir(&locked).unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&locked)
            .unwrap();
        let failed = analyze_with_capture(&locked, 1, false, None);
        let (_, records) = analyze_with_capture(&root, 1, false, None).unwrap();
        drop(lock);
        fs::remove_dir_all(&root).unwrap();
        assert!(failed.is_err());
        assert_eq!(records.unreadable, 1);
        assert!(records.directories.is_empty());
    }

    #[test]
    fn capture_skips_reparse_entries_and_rejects_reparse_roots() {
        let root = temp_root("links");
        let target = root.join("target");
        let link = root.join("link");
        fs::create_dir_all(target.join("nested")).unwrap();
        fs::write(target.join("file"), b"abc").unwrap();
        if let Err(err) = symlink_dir(&target, &link) {
            fs::remove_dir_all(&root).unwrap();
            // Windows may require Developer Mode or an elevated token to create links.
            assert_eq!(err.raw_os_error(), Some(1314));
            return;
        }
        let (report, records) = analyze_with_capture(&root, 1, false, None).unwrap();
        assert!(analyze_with_capture(&link, 1, false, None).is_err());
        assert!(analyze_with_capture(&link.join("nested"), 1, false, None).is_err());
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(report.total_bytes, 3);
        assert_eq!(records.directories.len(), 2);
        assert_eq!(records.unreadable, 0);
    }
}
