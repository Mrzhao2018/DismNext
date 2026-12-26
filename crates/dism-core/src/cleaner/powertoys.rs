//! Only per-user x64 installers in the updater's own download directory.
use super::versions::{parse_version, VersionGuard};
use super::{old_enough, record_file_with_meta, CollectedFiles, SystemInfo, TargetKey};
use crate::evaluator::{read_file_version_uncached, read_version_resource};
use crate::file_stamp::{open_for_verification, single_link, TargetStamp};
use crate::startup::is_microsoft_signed;
use crate::win_util::{pin_directory, FILE_ATTRIBUTE_REPARSE_POINT};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use windows_sys::Win32::Storage::FileSystem::{
    VerQueryValueW, DELETE, FILE_READ_DATA, FILE_SHARE_READ,
};

pub(super) const MIN_AGE: Duration = Duration::from_secs(30 * 86_400);
const UPDATES: &str = r"Microsoft\PowerToys\Updates";
type Version = [u16; 4];

pub(super) struct Download {
    pub(super) path: PathBuf,
    pub(super) version: Option<Version>,
    pub(super) installed: Option<Version>,
    pub(super) eligible: bool,
}

fn package_version(path: &Path) -> Option<Version> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    let text = name
        .strip_prefix("powertoysusersetup-")?
        .strip_suffix("-x64.exe")?;
    if text
        .split('.')
        .any(|part| part.len() > 1 && part.starts_with('0'))
    {
        return None;
    }
    parse_version(text).filter(|version| *version != [0; 4])
}

// VerQueryValueW reports byte counts for translations and UTF-16 units for strings.
fn query<'a>(bytes: &'a [u8], key: &str, width: usize) -> Option<&'a [u8]> {
    let key: Vec<_> = key.encode_utf16().chain(Some(0)).collect();
    let mut value = std::ptr::null_mut();
    let mut len = 0;
    let found =
        unsafe { VerQueryValueW(bytes.as_ptr().cast(), key.as_ptr(), &mut value, &mut len) };
    if found == 0 || value.is_null() {
        return None;
    }
    let start = (value as usize).checked_sub(bytes.as_ptr() as usize)?;
    bytes.get(start..start.checked_add((len as usize).checked_mul(width)?)?)
}

fn matches_product(path: &Path, products: &[&str]) -> bool {
    let (Some(name), Some(bytes)) = (
        path.file_name().and_then(|s| s.to_str()),
        read_version_resource(path),
    ) else {
        return false;
    };
    let Some(translations) = query(&bytes, r"\VarFileInfo\Translation", 1) else {
        return false;
    };
    translations.as_chunks::<4>().0.iter().any(|pair| {
        let language = u16::from_le_bytes([pair[0], pair[1]]);
        let codepage = u16::from_le_bytes([pair[2], pair[3]]);
        let field = |key: &str| {
            let key = format!(r"\StringFileInfo\{language:04x}{codepage:04x}\{key}");
            let raw = query(&bytes, &key, 2)?;
            let text: Vec<_> = raw
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .take_while(|&c| c != 0)
                .collect();
            String::from_utf16(&text).ok()
        };
        field("ProductName").is_some_and(|p| products.contains(&p.as_str()))
            && field("OriginalFilename").is_some_and(|original| original.eq_ignore_ascii_case(name))
    }) && is_microsoft_signed(path)
}

fn installed_program(local: &Path) -> Option<(VersionGuard, Version)> {
    let dir = local.join("PowerToys");
    let _pins = pin_directory(&dir, false).ok()?;
    let exe = dir.join("PowerToys.exe");
    let (guard, version) = VersionGuard::installed(&exe)?;
    let file = guard.lock()?;
    (version != [0; 4] && single_link(&file) && matches_product(&exe, &["PowerToys"]))
        .then_some((guard, version))
}

// Both callers pin the parent chain and hold the file against writes and
// replacement while Windows reads version and signature data by name.
pub(super) fn verify(path: &Path, installed: Version) -> bool {
    let Some(version) = package_version(path).filter(|v| *v < installed) else {
        return false;
    };
    path.parent()
        .is_some_and(|parent| parent.ends_with(UPDATES))
        && read_file_version_uncached(path)
            .as_deref()
            .and_then(parse_version)
            == Some(version)
        && matches_product(path, &["PowerToys (Preview) x64", "PowerToys x64"])
}

fn check_file(
    path: &Path,
    cutoff: SystemTime,
    verify_package: impl FnOnce() -> bool,
) -> Option<()> {
    let file = open_for_verification(path, false, FILE_READ_DATA, FILE_SHARE_READ).ok()?;
    let stamp = TargetStamp::read(&file, false).ok()?;
    if !single_link(&file) || !old_enough(&file.metadata().ok()?, Some(cutoff)) || !verify_package()
    {
        return None;
    }
    drop(file);
    // Probe exclusive access without deleting anything, even when the generic
    // cleanup scanner has exhausted its lock-probe budget.
    let exclusive = open_for_verification(path, false, DELETE | FILE_READ_DATA, 0).ok()?;
    (single_link(&exclusive) && TargetStamp::read(&exclusive, false).ok()? == stamp).then_some(())
}

fn scan(
    local: &Path,
    cutoff: SystemTime,
    cancelled: &impl Fn() -> bool,
    mut visit: impl FnMut(Download, Option<&Arc<VersionGuard>>),
) -> bool {
    if cancelled() || local.file_name().is_none() {
        return true;
    }
    let root = local.join(UPDATES);
    let _pins = match pin_directory(&root, false) {
        Ok(pins) => pins,
        Err(error) => return error.kind() != io::ErrorKind::NotFound,
    };
    if crate::diskmap::is_protected_recycle_target(&root) {
        return true;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return true;
    };
    let (guard, installed) = installed_program(local)
        .map(|(guard, version)| (Some(Arc::new(guard)), Some(version)))
        .unwrap_or_default();
    let mut partial = false;
    for entry in entries {
        if cancelled() {
            return true;
        }
        let Ok(entry) = entry else {
            partial = true;
            continue;
        };
        let path = entry.path();
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            partial = true;
            continue;
        };
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            continue;
        }
        let version = package_version(&path);
        let eligible = version.zip(installed).is_some_and(|(version, current)| {
            version < current
                && old_enough(&meta, Some(cutoff))
                && check_file(&path, cutoff, || verify(&path, current)).is_some()
        });
        visit(
            Download {
                path,
                version,
                installed,
                eligible,
            },
            guard.as_ref(),
        );
    }
    partial
}

pub(super) fn inspect(
    local: &Path,
    cutoff: SystemTime,
    cancelled: &impl Fn() -> bool,
) -> (Vec<Download>, bool) {
    let mut downloads = Vec::new();
    let partial = scan(local, cutoff, cancelled, |item, _| downloads.push(item));
    (downloads, partial)
}

pub(super) fn collect(
    sys: &SystemInfo,
    files: &mut CollectedFiles<'_>,
    seen: &mut HashSet<TargetKey>,
    budget: &mut usize,
) {
    let (Some(local), Some(cutoff)) = (std::env::var_os("LOCALAPPDATA"), files.modified_before)
    else {
        return;
    };
    let progress = files.index.and_then(|(index, _)| index.progress);
    scan(
        Path::new(&local),
        cutoff,
        &|| progress.is_some_and(|p| p.is_cancelled()),
        |item, guard| {
            if let Some(guard) = guard.filter(|_| item.eligible && !files.cancelled()) {
                files.version_guard = Some(Arc::clone(guard));
                record_file_with_meta(&item.path, None, files, seen, sys.is_admin, budget);
                files.version_guard = None;
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    const PACKAGE: &str = "PowerToysUserSetup-0.103.3551.0-x64.exe";

    #[test]
    fn only_canonical_per_user_x64_names_have_a_version() {
        for name in [PACKAGE.to_owned(), PACKAGE.to_ascii_lowercase()] {
            assert_eq!(package_version(Path::new(&name)), Some([0, 103, 3551, 0]));
        }
        for name in [
            "PowerToysSetup-0.103.3551.0-x64.exe",
            "PowerToysUserSetup-0.103.3551.0-arm64.exe",
            "PowerToysUserSetup-0.103.3551.0-x86.exe",
            "PowerToysUserSetup-0.103.3551-x64.exe",
            "PowerToysUserSetup-0.103.3551.0.1-x64.exe",
            "PowerToysUserSetup-0.103.3551.0-x64.exe.part",
            "PowerToysUserSetup-0.0103.3551.0-x64.exe",
            "PowerToysUserSetup-0.+103.3551.0-x64.exe",
            "PowerToysUserSetup-0.103.65536.0-x64.exe",
            "PowerToysUserSetup-0.0.0.0-x64.exe",
        ] {
            assert_eq!(package_version(Path::new(name)), None, "{name}");
        }
    }

    #[test]
    fn inspection_is_shallow_and_never_accepts_a_filename_alone() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let local = std::env::temp_dir().join(format!("dnp-{}-{nonce:x}", std::process::id()));
        fs::create_dir(&local).unwrap();
        let root = local.join(UPDATES);
        fs::create_dir_all(root.join("nested")).unwrap();
        let path = root.join(PACKAGE);
        fs::write(&path, b"unverified").unwrap();
        fs::write(root.join("other.exe"), b"unknown").unwrap();
        fs::write(root.join("nested").join(PACKAGE), b"nested").unwrap();
        fs::write(root.join("partial.exe.tmp"), b"incomplete").unwrap();
        let cutoff = SystemTime::now() - MIN_AGE;
        assert!(check_file(&path, cutoff, || true).is_none());
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(cutoff)
            .unwrap();
        let (items, partial) = inspect(&local, cutoff, &|| false);
        assert!(!partial);
        assert_eq!(items.len(), 2);
        assert!(items
            .iter()
            .all(|item| item.installed.is_none() && !item.eligible));
        assert!(items
            .iter()
            .any(|item| item.path == path && item.version == Some([0, 103, 3551, 0])));
        assert!(items.iter().any(|item| item.version.is_none()));
        assert!(inspect(&local, cutoff, &|| true).1);
        assert!(check_file(&path, cutoff, || verify(&path, [0, 104, 0, 0])).is_none());

        // Simulate a valid installer to test the independent age, lock and link gates.
        assert!(check_file(&path, cutoff, || true).is_some());
        let held = fs::File::open(&path).unwrap();
        assert!(check_file(&path, cutoff, || true).is_none());
        drop(held);
        fs::hard_link(&path, root.join("linked")).unwrap();
        assert!(check_file(&path, cutoff, || true).is_none());
        assert_eq!(fs::read(&path).unwrap(), b"unverified");
        fs::remove_dir_all(local).unwrap();
    }
}
