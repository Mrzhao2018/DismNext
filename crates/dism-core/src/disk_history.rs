//! Explicit, local disk analysis history. A small JSON header can be read
//! without decompressing the complete directory and large file indexes.
use crate::catalog::CleanupRule;
use crate::diskmap::{analyze_with_capture, DiskAnalysisReport};
use crate::scan_progress::ScanProgress;
use crate::sysinfo::SystemInfo;
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, normalize_win_path, pin_directory,
    FILE_ATTRIBUTE_REPARSE_POINT,
};
use anyhow::{anyhow, ensure, Context, Result};
use chrono::Local;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use windows_sys::Win32::Storage::FileSystem::{
    GetVolumeInformationByHandleW, DELETE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

mod advice;
mod compare;
pub use advice::{advise_path, DiskAdvice};

const RETAIN_PER_ROOT: usize = 10;
const MAX_HEADER: u64 = 128 * 1024;
const MAX_INDEX: u64 = 256 * 1024 * 1024;
static MUTATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiskHistoryItem {
    pub id: String,
    pub root_id: String,
    pub root_path: String,
    pub recorded_at: String,
    pub total_bytes: u64,
    pub total_files: usize,
    pub total_dirs: usize,
    pub unreadable: usize,
    pub is_admin: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoredScan {
    item: DiskHistoryItem,
    directories: Vec<(String, u64)>,
    large_files: Vec<(String, u64, u64)>,
}

// Compress in bounded chunks so a large scan doesn't need a second full copy
// of the uncompressed index in memory.
struct IndexWriter<'a> {
    encoder: GzEncoder<Vec<u8>>,
    written: u64,
    progress: &'a ScanProgress,
}

impl Write for IndexWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.progress.is_cancelled() {
            return Err(io::Error::other("Scan cancelled"));
        }
        if self.written + buf.len() as u64 >= MAX_INDEX {
            return Err(io::Error::other(
                "目录索引过大，未保存。 / Directory index too large to save.",
            ));
        }
        let n = self.encoder.write(buf)?;
        self.written += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.encoder.flush()
    }
}

#[derive(Debug, Serialize)]
pub struct DiskChange {
    pub path: String,
    pub before_bytes: Option<u64>,
    pub after_bytes: Option<u64>,
    pub rule_id: Option<String>,
    pub created_since: bool,
}

#[derive(Debug, Serialize)]
pub struct DiskComparison {
    pub before: DiskHistoryItem,
    pub after: DiskHistoryItem,
    pub directories: Vec<DiskChange>,
    pub directory_changes: usize,
    pub large_files: Vec<DiskChange>,
    pub large_file_changes: usize,
}

#[derive(Debug, Serialize)]
pub struct TrendPoint {
    pub id: String,
    pub bytes: Option<u64>,
}

pub(crate) fn directory() -> PathBuf {
    crate::storage::data_directories()
        .primary
        .join("disk-history")
}

pub struct DiskHistory {
    dir: PathBuf,
}

impl DiskHistory {
    pub fn user_default() -> Self {
        Self { dir: directory() }
    }

    pub fn analyze(
        &self,
        path: &Path,
        max_depth: usize,
        measure_allocation: bool,
        progress: &ScanProgress,
    ) -> Result<(DiskAnalysisReport, DiskHistoryItem)> {
        progress.check()?;
        ensure!(is_local_drive_path(path) && !has_reparse_point_in_ancestors(path, true),
            "请选择本地绝对目录，不能使用重解析点。 / Select an absolute local directory without reparse points.");
        let canonical = path.canonicalize()?;
        let text = canonical.to_str().context("Invalid path encoding")?;
        let root = Path::new(text.strip_prefix(r"\\?\").unwrap_or(text));
        ensure!(
            !normalize_win_path(root).starts_with(normalize_win_path(&self.dir)),
            "不能记录历史目录本身。 / Cannot track the history folder itself."
        );
        let is_admin = crate::sysinfo::is_administrator();
        let root_id = root_identifier(root, is_admin)?;
        let (report, capture) =
            analyze_with_capture(root, max_depth, measure_allocation, Some(progress))?;
        progress.check()?;
        ensure!(
            root_id == root_identifier(root, is_admin)?,
            "Scan volume changed"
        );
        let item = DiskHistoryItem {
            id: new_id(),
            root_id,
            root_path: report.root_path.clone(),
            recorded_at: Local::now().to_rfc3339(),
            total_bytes: report.total_bytes,
            total_files: report.total_files,
            total_dirs: report.total_dirs,
            unreadable: capture.unreadable,
            is_admin,
        };
        self.save(
            StoredScan {
                item: item.clone(),
                directories: capture.directories,
                large_files: capture.large_files,
            },
            progress,
        )?;
        Ok((report, item))
    }

    fn save(&self, scan: StoredScan, progress: &ScanProgress) -> Result<()> {
        progress.check()?;
        let mut header = serde_json::to_vec(&scan.item)?;
        ensure!(
            (header.len() as u64) < MAX_HEADER,
            "History header too large"
        );
        header.push(b'\n');
        let mut index = IndexWriter {
            encoder: GzEncoder::new(Vec::new(), Compression::fast()),
            written: 0,
            progress,
        };
        let mut writer = BufWriter::with_capacity(256 * 1024, &mut index);
        let result = serde_json::to_writer(&mut writer, &scan);
        progress.check()?;
        result?;
        let flushed = writer.into_inner();
        progress.check()?;
        flushed.map_err(|err| err.into_error())?;
        let output = index.encoder.finish()?;
        let _guard = MUTATION
            .lock()
            .map_err(|_| anyhow!("History lock unavailable"))?;
        progress.check()?;
        let _pins = pin_directory(&self.dir, true)?;
        let path = self.path(&scan.item.id)?;
        let previous = self.list()?;
        // Cancellation is still effective during indexing and compression. Once
        // the file can be published, the UI must report the saved snapshot.
        progress.begin_commit()?;
        // Windows disallows a rename into a directory pinned against writes.
        // Exclusively create the unique file, then publish its header last so
        // an incomplete index is never visible to list() after interruption.
        let mut file = File::options()
            .write(true)
            .create_new(true)
            .access_mode(FILE_GENERIC_WRITE | DELETE)
            .share_mode(0)
            .open(path)?;
        let write = (|| -> io::Result<()> {
            file.seek(SeekFrom::Start(header.len() as u64))?;
            file.write_all(&output)?;
            file.sync_data()?;
            file.rewind()?;
            file.write_all(&header)?;
            file.sync_all()
        })();
        if let Err(err) = write {
            let _ = crate::file_stamp::delete_open_target(&file, false);
            return Err(err.into());
        }
        drop(file);
        for old in previous
            .iter()
            .filter(|item| item.root_id == scan.item.root_id)
            .skip(RETAIN_PER_ROOT - 1)
        {
            // A locked old file must not invalidate a newly committed snapshot.
            // Retry the retention pass on the next save.
            let _ = self.remove(&old.id);
        }
        Ok(())
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        ensure!(valid_id(id), "Invalid disk history ID");
        Ok(self.dir.join(format!("{id}.dnh")))
    }

    fn header(&self, id: &str, deleting: bool) -> Result<(DiskHistoryItem, BufReader<File>)> {
        let access = FILE_GENERIC_READ | if deleting { DELETE } else { 0 };
        let file = crate::file_stamp::open_for_verification(
            &self.path(id)?,
            false,
            access,
            FILE_SHARE_READ | FILE_SHARE_DELETE,
        )?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Invalid history file"
        );
        let mut reader = BufReader::new(file);
        let mut line = Vec::new();
        reader
            .by_ref()
            .take(MAX_HEADER)
            .read_until(b'\n', &mut line)?;
        ensure!(line.last() == Some(&b'\n'), "Invalid disk history header");
        let item: DiskHistoryItem = serde_json::from_slice(&line)?;
        ensure!(
            item.id == id && valid_id(&item.root_id) && Path::new(&item.root_path).is_absolute(),
            "Mismatched disk history header"
        );
        Ok((item, reader))
    }

    pub fn list(&self) -> Result<Vec<DiskHistoryItem>> {
        if !self.dir.try_exists()? {
            return Ok(Vec::new());
        }
        let _pins = pin_directory(&self.dir, false)?;
        let mut items = Vec::new();
        for entry in fs::read_dir(&self.dir)? {
            let name = entry?.file_name();
            if let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".dnh")) {
                if let Ok((item, _)) = self.header(id, false) {
                    items.push(item);
                }
            }
        }
        items.sort_unstable_by(|a, b| b.id.cmp(&a.id));
        Ok(items)
    }

    fn load(&self, id: &str) -> Result<StoredScan> {
        let _pins = pin_directory(&self.dir, false)?;
        let (item, reader) = self.header(id, false)?;
        let mut bytes = Vec::new();
        GzDecoder::new(reader)
            .take(MAX_INDEX)
            .read_to_end(&mut bytes)?;
        ensure!((bytes.len() as u64) < MAX_INDEX, "Oversized history file");
        let scan: StoredScan = serde_json::from_slice(&bytes)?;
        ensure!(
            scan.item == item,
            "Disk history header does not match index"
        );
        Ok(scan)
    }

    pub fn compare(
        &self,
        before_id: &str,
        after_id: &str,
        rules: &[CleanupRule],
        sys: &SystemInfo,
    ) -> Result<DiskComparison> {
        ensure!(
            before_id < after_id,
            "请选择不同的记录，并将较早记录作为基准。 / Choose an earlier baseline."
        );
        let before = self.load(before_id)?;
        let after = self.load(after_id)?;
        ensure!(before.item.root_id == after.item.root_id && before.item.is_admin == after.item.is_admin
            && normalize_win_path(Path::new(&before.item.root_path)) == normalize_win_path(Path::new(&after.item.root_path)),
            "请选择同一位置、同一权限的记录。 / Select scans of the same location and privilege level.");
        Ok(compare::compare(before, after, rules, sys))
    }

    pub fn trend(&self, root_id: &str, relative_path: &str) -> Result<Vec<TrendPoint>> {
        ensure!(valid_id(root_id), "Invalid disk history root");
        let path = compare::key(relative_path);
        let mut points = Vec::new();
        for item in self
            .list()?
            .into_iter()
            .filter(|item| item.root_id == root_id)
            .take(RETAIN_PER_ROOT)
        {
            let bytes = if path.is_empty() {
                Some(item.total_bytes)
            } else {
                self.load(&item.id)?
                    .directories
                    .into_iter()
                    .find(|(p, _)| compare::key(p) == path)
                    .map(|(_, size)| size)
            };
            points.push(TrendPoint { id: item.id, bytes });
        }
        points.reverse();
        Ok(points)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let _guard = MUTATION
            .lock()
            .map_err(|_| anyhow!("History lock unavailable"))?;
        let _pins = pin_directory(&self.dir, false)?;
        self.remove(id)
    }

    fn remove(&self, id: &str) -> Result<()> {
        let (_, reader) = self.header(id, true)?;
        crate::file_stamp::delete_open_target(reader.get_ref(), false)?;
        Ok(())
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

fn new_id() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!(
        "{:016x}{:08x}{:08x}",
        Local::now().timestamp_nanos_opt().unwrap_or_default(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

// Include the volume so that reusing a drive letter for another disk does not
// compare two unrelated trees. Keep elevated and standard scans separate.
fn root_identifier(root: &Path, admin: bool) -> Result<String> {
    let handle = crate::file_stamp::open_for_verification(
        root,
        true,
        0,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
    )?;
    let mut serial = 0u32;
    let ok = unsafe {
        GetVolumeInformationByHandleW(
            handle.as_raw_handle(),
            null_mut(),
            0,
            &mut serial,
            null_mut(),
            null_mut(),
            null_mut(),
            0,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let key = format!("{}|{serial}|{admin}", normalize_win_path(root).display());
    Ok(blake3::hash(key.as_bytes()).to_hex()[..32].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        history: DiskHistory,
    }

    impl Fixture {
        fn new() -> Result<Self> {
            let root = std::env::temp_dir().join(format!("dismnext-history-{}", new_id()));
            fs::create_dir(&root)?;
            let history = DiskHistory {
                dir: root.join("records"),
            };
            Ok(Self { root, history })
        }

        fn record(&self, path: &Path) -> Result<DiskHistoryItem> {
            Ok(self
                .history
                .analyze(path, 1, false, &ScanProgress::default())?
                .1)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn reopen_compare_trend_and_remove_only_the_record() -> Result<()> {
        let test = Fixture::new()?;
        let path = test.root.join("input");
        let cache = path.join("Cache");
        fs::create_dir_all(&cache)?;
        let file = cache.join("sample");
        fs::write(&file, b"one")?;
        assert!(test.history.list()?.is_empty());
        assert!(!test.history.dir.exists());
        let first = test.record(&path)?;
        fs::write(&file, b"one two")?;
        fs::create_dir(cache.join("空目录"))?;
        let progress = ScanProgress::default();
        let (_, second) = test.history.analyze(&path, 1, true, &progress)?;
        progress.cancel();
        assert!(!progress.is_cancelled());

        let reopened = DiskHistory {
            dir: test.history.dir.clone(),
        };
        assert_eq!(reopened.list()?, [second.clone(), first.clone()]);
        let sys = SystemInfo::collect();
        let diff = reopened.compare(&first.id, &second.id, &[], &sys)?;
        assert_eq!(diff.directory_changes, 1);
        let change = &diff.directories[0];
        assert_eq!(change.path, "Cache");
        assert_eq!(
            (change.before_bytes, change.after_bytes),
            (Some(3), Some(7))
        );
        let values = |path| -> Result<Vec<_>> {
            Ok(reopened
                .trend(&second.root_id, path)?
                .iter()
                .map(|p| p.bytes)
                .collect())
        };
        assert_eq!(values("")?, [Some(3), Some(7)]);
        assert_eq!(values("cache")?, [Some(3), Some(7)]);
        assert_eq!(values("cache/空目录")?, [None, Some(0)]);
        assert!(reopened.compare(&second.id, &first.id, &[], &sys).is_err());
        assert!(reopened.compare(&first.id, &first.id, &[], &sys).is_err());
        let other = test.record(&cache)?;
        assert_ne!(first.root_id, other.root_id);
        assert!(reopened.compare(&first.id, &other.id, &[], &sys).is_err());
        reopened.delete(&first.id)?;
        assert_eq!(reopened.list()?, [other, second]);
        assert_eq!(fs::read(file)?, b"one two");
        Ok(())
    }

    #[test]
    fn retention_applies_per_location_and_cancelled_save_does_not_prune() -> Result<()> {
        let test = Fixture::new()?;
        let path = test.root.join("watched");
        fs::create_dir_all(path.join("other"))?;
        let other = test.record(&path.join("other"))?;
        let first = test.record(&path)?;
        for _ in 1..RETAIN_PER_ROOT {
            test.record(&path)?;
        }
        let progress = ScanProgress::default();
        progress.cancel();
        let mut scan = test.history.load(&first.id)?;
        scan.item.id = new_id();
        assert!(test.history.save(scan, &progress).is_err());
        assert!(test.history.list()?.contains(&first));
        let last = test.record(&path)?;
        let list = test.history.list()?;
        assert_eq!(list.len(), RETAIN_PER_ROOT + 1);
        assert_eq!(list[0], last);
        assert!(list.contains(&other));
        assert!(!list.contains(&first));
        Ok(())
    }

    #[test]
    fn invalid_ids_and_damaged_files_do_not_target_unrelated_data() -> Result<()> {
        let test = Fixture::new()?;
        let path = test.root.join("sample");
        fs::create_dir(&path)?;
        let item = test.record(&path)?;
        let name = new_id();
        let foreign = test.history.path(&name)?;
        fs::write(&foreign, b"foreign\n")?;
        assert!(test.history.delete("../sample").is_err());
        assert!(test.history.delete(&name).is_err());
        assert_eq!(fs::read(foreign)?, b"foreign\n");
        let mut damaged = serde_json::to_vec(&item)?;
        damaged.extend_from_slice(b"\ninvalid");
        fs::write(test.history.path(&item.id)?, damaged)?;
        assert!(test.history.load(&item.id).is_err());
        assert_eq!(test.history.list()?, std::slice::from_ref(&item));
        test.history.delete(&item.id)?;
        assert!(test.history.list()?.is_empty());
        Ok(())
    }
}
