//! One per-account snapshot shared by the desktop, CLI and MCP processes.
//! Keep the lock outside the file replaced by each commit.
use super::State;
use crate::file_stamp::{delete_open_target, open_for_verification, single_link, TargetStamp};
use crate::win_util::{pin_directory, FILE_ATTRIBUTE_REPARSE_POINT};
use anyhow::{anyhow, ensure, Result};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;
use windows_sys::Win32::Storage::FileSystem::{
    FileRenameInfo, SetFileInformationByHandle, DELETE, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_LIST_DIRECTORY, FILE_RENAME_INFO, FILE_SHARE_READ,
    FILE_SHARE_WRITE,
};

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const LOCK: &str = "cleanup-history.lock";
const DIRECTORY: &str = "cleanup-history";
const SNAPSHOT: &str = "history.json";
const PREFIX: &[u8] = br#"{"DismNext.cleanup-history.v1":"#;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Document<T> {
    #[serde(rename = "DismNext.cleanup-history.v1")]
    state: T,
}

/// Only a recognized, fully read snapshot can be offered for explicit recovery.
#[derive(Debug)]
pub struct HistoryDamage {
    pub fingerprint: String,
}

impl std::fmt::Display for HistoryDamage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Damaged cleanup history")
    }
}
impl std::error::Error for HistoryDamage {}

#[cfg(not(test))]
fn profile() -> Result<PathBuf> {
    use crate::win_util::normalize_win_path;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_LocalAppData, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

    let path = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| anyhow!("Local AppData directory unavailable"))?;
    if crate::sysinfo::is_administrator() {
        let raw = unsafe { SHGetKnownFolderPath(&FOLDERID_LocalAppData, KF_FLAG_DEFAULT, None)? };
        let known = PathBuf::from(OsString::from_wide(unsafe { raw.as_wide() }));
        unsafe { CoTaskMemFree(Some(raw.0.cast())) };
        ensure!(
            normalize_win_path(&path) == normalize_win_path(&known),
            "Unexpected administrator history location"
        );
        return Ok(known.join("DismNext"));
    }
    Ok(path.join("DismNext"))
}

#[cfg(test)]
fn profile() -> Result<PathBuf> {
    thread_local! { static ROOT: tests::Fixture = tests::Fixture::new(); }
    Ok(ROOT.with(|root| root.0.clone()))
}

pub(super) fn read() -> Result<State> {
    read_at(&profile()?)
}

pub(super) fn update<T>(mutate: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
    update_at(&profile()?, mutate)
}

pub(super) fn clear() -> Result<State> {
    clear_at(&profile()?, None)
}

pub(super) fn reset_damaged(fingerprint: &str) -> Result<State> {
    clear_at(&profile()?, Some(fingerprint))
}

fn verify_file(file: &File) -> Result<()> {
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && single_link(file),
        "Unsafe cleanup history file"
    );
    Ok(())
}

fn lock(root: &Path, create: bool) -> Result<Option<File>> {
    let started = Instant::now();
    let path = root.join(LOCK);
    loop {
        match OpenOptions::new()
            .read(true)
            .write(create)
            .create(create)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)
        {
            Ok(file) => {
                verify_file(&file)?;
                ensure!(file.metadata()?.len() == 0, "Invalid history lock file");
                return Ok(Some(file));
            }
            Err(e) if !create && e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e)
                if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
                    && started.elapsed() < Duration::from_secs(3) =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

fn open_snapshot(path: &Path) -> Result<Option<File>> {
    match open_for_verification(path, false, FILE_GENERIC_READ, FILE_SHARE_READ) {
        Ok(file) => {
            verify_file(&file)?;
            Ok(Some(file))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn decode(bytes: &[u8]) -> Result<State> {
    ensure!(
        bytes.len() as u64 <= MAX_BYTES,
        "Cleanup history is too large"
    );
    let state = serde_json::from_slice::<Document<State>>(bytes)
        .map_err(|_| anyhow!("Invalid or unsupported cleanup history"))
        .and_then(|doc| {
            doc.state.validate()?;
            Ok(doc.state)
        });
    state.map_err(|error| {
        // Keep unknown versions, mixed envelopes and unrelated files intact.
        // A torn write can end mid-document, after our exact version marker.
        let recognized = match serde_json::from_slice::<Document<serde::de::IgnoredAny>>(bytes) {
            Ok(_) => true,
            Err(e) => (e.is_eof() || e.is_syntax()) && bytes.starts_with(PREFIX),
        };
        if recognized {
            HistoryDamage {
                fingerprint: blake3::hash(bytes).to_hex().to_string(),
            }
            .into()
        } else {
            error
        }
    })
}

fn encode(state: &State) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(&Document { state })?;
    ensure!(
        bytes.len() as u64 <= MAX_BYTES,
        "Cleanup history is too large"
    );
    Ok(bytes)
}

fn read_at(root: &Path) -> Result<State> {
    let _parents = match pin_directory(root, false) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(State::default()),
        result => result?,
    };
    let _lock = lock(root, false)?;
    let dir = root.join(DIRECTORY);
    let _dir = match pin_directory(&dir, false) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(State::default()),
        result => result?,
    };
    let Some(file) = open_snapshot(&dir.join(SNAPSHOT))? else {
        return Ok(State::default());
    };
    let mut data = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut data)?;
    decode(&data)
}

fn update_at<T>(root: &Path, mutate: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
    commit(root, |raw| {
        let mut state = raw.map(decode).transpose()?.unwrap_or_default();
        let before = encode(&state)?;
        let result = mutate(&mut state)?;
        state.validate()?;
        let after = encode(&state)?;
        Ok((result, (before != after).then_some(after)))
    })
}

fn clear_at(root: &Path, recovery: Option<&str>) -> Result<State> {
    commit(root, |raw| {
        // The user approved one damaged snapshot. Recheck both its condition
        // and contents under the writer lock before replacing anything.
        let enabled = match recovery {
            Some(expected) => {
                let bytes = raw.ok_or_else(|| anyhow!("Cleanup history disappeared"))?;
                ensure!(
                    decode(bytes).is_err_and(|e| e
                        .downcast_ref::<HistoryDamage>()
                        .is_some_and(|d| d.fingerprint == expected)),
                    "Cleanup history changed. Reload before trying again."
                );
                #[derive(Deserialize)]
                struct Settings {
                    enabled: bool,
                }
                // If the old setting cannot be read, fail closed.
                serde_json::from_slice::<Document<Settings>>(bytes)
                    .is_ok_and(|doc| doc.state.enabled)
            }
            None => raw.map(decode).transpose()?.unwrap_or_default().enabled,
        };
        let state = State {
            enabled,
            // Ignore scans already in flight at clear time. If disabled, the
            // next opt-in sets its own cutoff instead.
            resumed_at: enabled.then(super::now),
            ..Default::default()
        };
        let data = encode(&state)?;
        Ok((state, (raw != Some(data.as_slice())).then_some(data)))
    })
}

fn commit<T>(
    root: &Path,
    change: impl FnOnce(Option<&[u8]>) -> Result<(T, Option<Vec<u8>>)>,
) -> Result<T> {
    let _parents = pin_directory(root, true)?;
    let _lock = lock(root, true)?;
    let dir = root.join(DIRECTORY);
    let pins = pin_directory(&dir, true)?;
    let path = dir.join(SNAPSHOT);
    let old = open_snapshot(&path)?;
    let stamp = old
        .as_ref()
        .map(|f| TargetStamp::read(f, false))
        .transpose()?;
    let mut bytes = Vec::new();
    if let Some(file) = &old {
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    }
    let (result, data) = change(old.as_ref().map(|_| bytes.as_slice()))?;
    let Some(data) = data else {
        return Ok(result);
    };
    let temp_path = dir.join(format!(
        "{}.{}.tmp",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    let mut temp = OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(FILE_GENERIC_WRITE | DELETE)
        .share_mode(0)
        .open(&temp_path)?;
    let persist = (|| -> Result<()> {
        temp.write_all(&data)?;
        temp.sync_all()?;
        verify_file(&temp)?;
        drop(old);
        let current = open_snapshot(&path)?
            .as_ref()
            .map(|f| TargetStamp::read(f, false))
            .transpose()?;
        ensure!(current == stamp, "Cleanup history changed during update");
        // Windows requires write sharing on the destination directory for a
        // rename. Keep it pinned against deletion, together with all parents.
        let _leaf = open_for_verification(
            &dir,
            true,
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
        )?;
        drop(pins);
        publish(&temp, &path, stamp.is_some())?;
        Ok(())
    })();
    if let Err(error) = persist {
        let _ = delete_open_target(&temp, false);
        return Err(error);
    }
    Ok(result)
}

// Rename by handle so the temporary path cannot be substituted after sync.
fn publish(file: &File, target: &Path, replace: bool) -> io::Result<()> {
    use std::mem::{offset_of, size_of, size_of_val};
    let name: Vec<u16> = target.as_os_str().encode_wide().collect();
    let size = size_of::<FILE_RENAME_INFO>() + size_of_val(name.as_slice());
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The header has pointer alignment. The allocation includes the trailing
    // UTF-16 file name and zero padding, and lives until the synchronous call returns.
    let ok = unsafe {
        (*info).Anonymous.ReplaceIfExists = u8::from(replace);
        (*info).FileNameLength = size_of_val(name.as_slice()) as u32;
        let path = info
            .cast::<u8>()
            .add(offset_of!(FILE_RENAME_INFO, FileName))
            .cast::<u16>();
        std::ptr::copy_nonoverlapping(name.as_ptr(), path, name.len());
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            size as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    pub(super) struct Fixture(pub(super) PathBuf);

    impl Fixture {
        pub(super) fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let base = std::env::temp_dir().join(format!(
                "dn-history-{}-{}-{}",
                std::process::id(),
                chrono::Utc::now().timestamp_nanos_opt().unwrap(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&base).unwrap();
            Self(base.join("DismNext"))
        }

        fn path(&self) -> PathBuf {
            self.0.join(DIRECTORY).join(SNAPSHOT)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.path());
            let _ = fs::remove_file(self.0.join(LOCK));
            let _ = fs::remove_dir(self.0.join(DIRECTORY));
            let _ = fs::remove_dir(&self.0);
            let _ = fs::remove_dir(self.0.parent().unwrap());
        }
    }

    fn flip(root: &Path) -> Result<()> {
        update_at(root, |s| {
            s.enabled = !s.enabled;
            Ok(())
        })
    }

    #[test]
    fn initial_read_is_side_effect_free_and_no_change_keeps_snapshot() -> Result<()> {
        let f = Fixture::new();
        assert!(read_at(&f.0)?.enabled);
        assert!(!f.0.exists());
        flip(&f.0)?;
        assert!(!read_at(&f.0)?.enabled);
        let before = TargetStamp::read(&File::open(f.path())?, false)?;
        update_at(&f.0, |_| Ok(()))?;
        assert!(!clear_at(&f.0, None)?.enabled);
        assert!(before == TargetStamp::read(&File::open(f.path())?, false)?);
        assert!(update_at::<()>(&f.0, |s| {
            s.enabled = true;
            anyhow::bail!("aborted")
        })
        .is_err());
        assert!(!read_at(&f.0)?.enabled);
        flip(&f.0)?;
        assert!(read_at(&f.0)?.enabled);
        let cutoff = clear_at(&f.0, None)?.resumed_at;
        assert!(cutoff.is_some());
        assert_eq!(read_at(&f.0)?.resumed_at, cutoff);
        Ok(())
    }

    #[test]
    fn reset_requires_the_exact_damaged_snapshot_and_preserves_the_setting() -> Result<()> {
        let f = Fixture::new();
        flip(&f.0)?;
        let original = fs::read(f.path())?;
        let torn = &original[..original.len() - 1];
        fs::write(f.path(), torn)?;
        let damage = read_at(&f.0).unwrap_err().downcast::<HistoryDamage>()?;
        let approved = Some(damage.fingerprint.as_str());
        assert!(clear_at(&f.0, None).is_err());
        assert!(clear_at(&f.0, Some("wrong")).is_err());
        assert!(flip(&f.0).is_err());
        assert_eq!(fs::read(f.path())?, torn);
        fs::write(f.path(), &original)?;
        assert!(clear_at(&f.0, approved).is_err());
        assert_eq!(fs::read(f.path())?, original);
        fs::write(f.path(), torn)?;
        assert!(!clear_at(&f.0, approved)?.enabled);
        assert!(!read_at(&f.0)?.enabled);
        for enabled in [true, false] {
            let bytes = serde_json::to_vec(&serde_json::json!({
                "DismNext.cleanup-history.v1": {"enabled":enabled, "records":null}
            }))?;
            fs::write(f.path(), &bytes)?;
            assert!(clear_at(&f.0, approved).is_err());
            assert_eq!(fs::read(f.path())?, bytes);
            let fresh = read_at(&f.0).unwrap_err().downcast::<HistoryDamage>()?;
            let restored = clear_at(&f.0, Some(&fresh.fingerprint))?;
            assert_eq!(restored.enabled, enabled);
            assert_eq!(restored.resumed_at.is_some(), enabled);
            assert!(restored.records.is_empty() && restored.samples.is_empty());
        }
        Ok(())
    }

    #[test]
    fn incomplete_reads_unknown_versions_and_unrelated_files_are_never_reset() -> Result<()> {
        let f = Fixture::new();
        flip(&f.0)?;
        OpenOptions::new()
            .write(true)
            .open(f.path())?
            .set_len(MAX_BYTES + 1)?;
        assert!(!read_at(&f.0).unwrap_err().is::<HistoryDamage>());
        assert!(flip(&f.0).is_err());
        assert!(clear_at(&f.0, None).is_err());
        assert!(clear_at(&f.0, Some("unknown")).is_err());
        assert_eq!(fs::metadata(f.path())?.len(), MAX_BYTES + 1);
        for content in [
            "unrelated content",
            r#"{"DismNext.cleanup-history.v2":{"enabled":false}}"#,
            r#"{"DismNext.cleanup-history.v1":{},"other":true}"#,
            r#"{"DismNext.cleanup-history.v2":{"#,
        ] {
            fs::write(f.path(), content)?;
            assert!(!read_at(&f.0).unwrap_err().is::<HistoryDamage>());
            assert!(clear_at(&f.0, None).is_err());
            let fingerprint = blake3::hash(content.as_bytes()).to_hex().to_string();
            assert!(clear_at(&f.0, Some(&fingerprint)).is_err());
            assert_eq!(fs::read(f.path())?, content.as_bytes());
        }
        Ok(())
    }

    #[test]
    fn blocked_publish_leaves_the_previous_snapshot_intact() -> Result<()> {
        let f = Fixture::new();
        flip(&f.0)?;
        let original = fs::read(f.path())?;
        let held = open_for_verification(&f.path(), false, FILE_GENERIC_READ, FILE_SHARE_READ)?;
        assert!(flip(&f.0).is_err());
        assert_eq!(fs::read(f.path())?, original);
        assert_eq!(fs::read_dir(f.0.join(DIRECTORY))?.count(), 1);
        drop(held);
        flip(&f.0)?;
        assert!(read_at(&f.0)?.enabled);
        Ok(())
    }

    #[test]
    fn lock_excludes_another_process() -> Result<()> {
        const CHECK: &str = "DISMNEXT_TEST_CHECK_HISTORY_LOCK";
        if let Some(lock_file) = std::env::var_os(CHECK) {
            let error = File::open(lock_file).unwrap_err();
            assert_eq!(error.raw_os_error(), Some(ERROR_SHARING_VIOLATION as i32));
            return Ok(());
        }
        let f = Fixture::new();
        update_at(&f.0, |_| {
            let result = std::process::Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "cleanup_history::store::tests::lock_excludes_another_process",
                ])
                .env(CHECK, f.0.join(LOCK))
                .output()?;
            assert!(result.status.success(), "{result:?}");
            Ok(())
        })?;
        assert!(!f.path().exists());
        Ok(())
    }

    #[test]
    fn aliases_and_directory_redirects_are_never_updated() -> Result<()> {
        let f = Fixture::new();
        flip(&f.0)?;
        let alias = f.0.join("outside.json");
        fs::hard_link(f.path(), &alias)?;
        assert!(read_at(&f.0).is_err());
        assert!(flip(&f.0).is_err());
        assert!(clear_at(&f.0, None).is_err());
        fs::remove_file(&alias)?;
        fs::remove_file(f.path())?;
        fs::remove_dir(f.0.join(DIRECTORY))?;
        let outside = f.0.join("unrelated");
        fs::create_dir(&outside)?;
        if std::os::windows::fs::symlink_dir(&outside, f.0.join(DIRECTORY)).is_ok() {
            assert!(read_at(&f.0).is_err());
            assert!(flip(&f.0).is_err());
            assert!(clear_at(&f.0, None).is_err());
            assert!(!outside.join(SNAPSHOT).exists());
            fs::remove_dir(f.0.join(DIRECTORY))?;
        }
        fs::remove_dir(outside)?;
        Ok(())
    }

    #[test]
    fn concurrent_updates_observe_the_previous_commit() -> Result<()> {
        let f = Fixture::new();
        let old = std::thread::scope(|scope| {
            let tasks: Vec<_> = (0..8)
                .map(|_| {
                    scope.spawn(|| {
                        update_at(&f.0, |s| {
                            let old = s.enabled;
                            std::thread::sleep(Duration::from_millis(4));
                            s.enabled = !old;
                            Ok(old)
                        })
                    })
                })
                .collect();
            tasks
                .into_iter()
                .map(|t| t.join().unwrap())
                .collect::<Result<Vec<_>>>()
        })?;
        assert_eq!(old.into_iter().filter(|&x| x).count(), 4);
        assert!(read_at(&f.0)?.enabled);
        Ok(())
    }
}
