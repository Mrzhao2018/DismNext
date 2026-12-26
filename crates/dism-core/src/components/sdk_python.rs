//! Read-only discovery. Installer registrations may outlive the files, and a
//! Windows SDK servicing update can add another entry for the same build.
use super::{real_dir, real_file, Candidate, Kind};
use crate::evaluator::version_strings;
use crate::file_stamp::open_for_verification;
use crate::uninstaller::Win32AppInfo;
use crate::win_util::{pin_directory, FILE_ATTRIBUTE_REPARSE_POINT};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Storage::FileSystem::{FILE_READ_DATA, FILE_SHARE_READ};
use winreg::enums::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
};
use winreg::RegKey;

const PSF: &str = "Python Software Foundation";
const SDK_DIRS: &[&str] = &[
    "Lib",
    "Include",
    "bin",
    "References",
    "UnionMetadata",
    "Redist",
    "Source",
    "Licenses",
    r"Platforms\UAP",
    r"Extension SDKs\WindowsDesktop",
    r"Extension SDKs\WindowsMobile",
    r"Extension SDKs\WindowsTeam",
];

fn candidate(kind: Kind, version: String, arch: &str) -> Candidate {
    Candidate {
        kind,
        version,
        arch: arch.to_owned(),
        paths: Vec::new(),
        app_ids: Vec::new(),
        managed_by_vs: false,
    }
}

fn numbers<const N: usize>(text: &str) -> Option<[u32; N]> {
    let mut parts = text.split('.');
    let mut result = [0; N];
    for value in &mut result {
        let part = parts.next()?;
        if (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *value = part.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

fn sdk_version(text: &str) -> Option<String> {
    let [10, 0, build @ 10000..=99999, _] = numbers(text)? else {
        return None;
    };
    Some(format!("10.0.{build}.0"))
}

fn sdk_registration(name: &str, publisher: &str) -> Option<String> {
    if !publisher.eq_ignore_ascii_case("Microsoft Corporation") {
        return None;
    }
    // DisplayVersion uses 10.1.*, while the product name uses the SDK's 10.0.*.
    sdk_version(name.strip_prefix("Windows Software Development Kit - Windows ")?)
}

fn sdk_markers(root: &Path, version: &str) -> bool {
    let libs = root.join("Lib").join(version).join("um");
    real_file(&root.join("Include").join(version).join(r"um\Windows.h"))
        && ["x64", "x86", "arm64", "arm"]
            .iter()
            .any(|arch| real_file(&libs.join(arch).join("kernel32.lib")))
}

// Accept a conventional layout on a custom drive, never a registry-supplied
// directory verbatim. Never inspect network or device names.
fn kit_root(value: &str) -> Option<PathBuf> {
    let drive = value.get(..3)?;
    if !matches!(drive.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', b'\\']) {
        return None;
    }
    ["", "Program Files (x86)", "Program Files"]
        .into_iter()
        .map(|base| Path::new(drive).join(base).join(r"Windows Kits\10"))
        .find(|p| {
            value
                .trim_end_matches('\\')
                .eq_ignore_ascii_case(&p.to_string_lossy())
        })
}

fn windows_kits(program_dirs: &BTreeSet<PathBuf>) -> BTreeSet<PathBuf> {
    let mut roots: BTreeSet<_> = program_dirs
        .iter()
        .map(|dir| dir.join(r"Windows Kits\10"))
        .collect();
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows Kits\Installed Roots",
            KEY_READ | view,
        ) else {
            continue;
        };
        let Ok(value) = key.get_value::<String, _>("KitsRoot10") else {
            continue;
        };
        roots.extend(kit_root(&value));
    }
    roots
}

fn sdk(apps: &[Win32AppInfo], roots: BTreeSet<PathBuf>, out: &mut Vec<Candidate>) {
    let mut groups = BTreeMap::new();
    for app in apps {
        if let Some(version) = sdk_registration(&app.display_name, &app.publisher) {
            groups
                .entry(version.clone())
                .or_insert_with(|| candidate(Kind::WindowsSdk, version, ""))
                .app_ids
                .push(app.id.clone());
        }
    }
    for root in roots {
        if !real_dir(&root) {
            continue;
        }
        // Stale Installed Roots keys and isolated bin folders are common.
        // Only infer an unregistered SDK from matching headers and import libraries.
        let include = root.join("Include");
        if real_dir(&include) {
            if let Ok(entries) = fs::read_dir(&include) {
                for entry in entries.flatten() {
                    let name = entry.file_name();
                    let Some(version) = name.to_str().and_then(sdk_version) else {
                        continue;
                    };
                    if name == version.as_str()
                        && !groups.contains_key(&version)
                        && sdk_markers(&root, &version)
                    {
                        groups.insert(version.clone(), candidate(Kind::WindowsSdk, version, ""));
                    }
                }
            }
        }
        for (version, item) in &mut groups {
            item.paths.extend(
                SDK_DIRS
                    .iter()
                    .map(|dir| root.join(dir).join(version))
                    .filter(|p| real_dir(p)),
            );
        }
    }
    out.extend(groups.into_values());
}

fn python_version(text: &str) -> Option<[u32; 3]> {
    let version @ [2 | 3, 0..=99, 0..=999] = numbers(text)? else {
        return None;
    };
    Some(version)
}

fn python_registration(name: &str, publisher: &str) -> Option<([u32; 3], &'static str)> {
    if !publisher.eq_ignore_ascii_case(PSF) {
        return None;
    }
    let (text, architecture) = name.strip_prefix("Python ")?.split_once(" (")?;
    let arch = match architecture.to_ascii_lowercase().as_str() {
        "64-bit)" => "x64",
        "32-bit)" => "x86",
        "arm64)" => "arm64",
        _ => return None,
    };
    Some((python_version(text)?, arch))
}

fn python_dirs(
    bases: &BTreeSet<PathBuf>,
    [major, minor]: [u32; 2],
) -> impl Iterator<Item = PathBuf> + '_ {
    bases.iter().flat_map(move |base| {
        ["", "-32", "-arm64"].map(|suffix| base.join(format!("Python{major}{minor}{suffix}")))
    })
}

fn core_series(tag: &str) -> Option<[u32; 2]> {
    let base = match tag.split_once('-') {
        Some((base, "32" | "64" | "arm64")) => base,
        None => tag,
        _ => return None,
    };
    let series @ [2 | 3, 0..=99] = numbers(base)? else {
        return None;
    };
    Some(series)
}

fn core_dirs(bases: &BTreeSet<PathBuf>, dirs: &mut BTreeMap<PathBuf, [u32; 2]>) {
    for (hive, view) in [
        (HKEY_CURRENT_USER, 0),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
    ] {
        let Ok(core) = RegKey::predef(hive)
            .open_subkey_with_flags(r"SOFTWARE\Python\PythonCore", KEY_READ | view)
        else {
            continue;
        };
        for tag in core.enum_keys().flatten() {
            let Some(series) = core_series(&tag) else {
                continue;
            };
            let Ok(key) =
                core.open_subkey_with_flags(format!(r"{tag}\InstallPath"), KEY_READ | view)
            else {
                continue;
            };
            let Ok(value) = key.get_value::<String, _>("") else {
                continue;
            };
            // Registry paths are hints only. Use the matching generated default,
            // never a project, a Conda environment or an arbitrary InstallPath.
            for dir in python_dirs(bases, series) {
                if value
                    .trim_end_matches('\\')
                    .eq_ignore_ascii_case(&dir.to_string_lossy())
                {
                    dirs.insert(dir, series);
                }
            }
        }
    }
}

fn machine(file: &mut (impl Read + Seek)) -> Option<&'static str> {
    let mut dos = [0; 64];
    file.read_exact(&mut dos).ok()?;
    if &dos[..2] != b"MZ" {
        return None;
    }
    let offset = u32::from_le_bytes(dos[60..].try_into().ok()?);
    file.seek(SeekFrom::Start(offset.into())).ok()?;
    let mut header = [0; 6];
    file.read_exact(&mut header).ok()?;
    match &header {
        b"PE\0\0\x64\x86" => Some("x64"),
        b"PE\0\0\x4c\x01" => Some("x86"),
        b"PE\0\0\x64\xaa" => Some("arm64"),
        _ => None,
    }
}

fn interpreter(dir: &Path, series: [u32; 2]) -> Option<([u32; 3], &'static str)> {
    let _pins = pin_directory(dir, false).ok()?;
    for marker in ["pyvenv.cfg", "conda-meta"] {
        if !dir
            .join(marker)
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return None;
        }
    }
    let path = dir.join("python.exe");
    let mut exe = open_for_verification(&path, false, FILE_READ_DATA, FILE_SHARE_READ).ok()?;
    let meta = exe.metadata().ok()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return None;
    }
    let arch = machine(&mut exe)?;
    let [company, product_version, original] =
        version_strings(&path, ["CompanyName", "ProductVersion", "OriginalFilename"])?;
    let version = python_version(&product_version)?;
    (company == PSF && original.eq_ignore_ascii_case("python.exe") && version[..2] == series)
        .then_some((version, arch))
}

fn python(apps: &[Win32AppInfo], mut bases: BTreeSet<PathBuf>, out: &mut Vec<Candidate>) {
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        bases.insert(local.join(r"Programs\Python"));
    }
    let mut dirs = BTreeMap::new();
    let mut groups = BTreeMap::new();
    let new = |([major, minor, patch], arch): ([u32; 3], &str)| {
        candidate(Kind::Python, format!("{major}.{minor}.{patch}"), arch)
    };
    for app in apps {
        if let Some(key @ ([major, minor, _], _)) =
            python_registration(&app.display_name, &app.publisher)
        {
            groups
                .entry(key)
                .or_insert_with(|| new(key))
                .app_ids
                .push(app.id.clone());
            let series = [major, minor];
            dirs.extend(python_dirs(&bases, series).map(|dir| (dir, series)));
        }
    }
    core_dirs(&bases, &mut dirs);
    for (dir, series) in dirs {
        if real_dir(&dir) {
            if let Some(key) = interpreter(&dir, series) {
                groups
                    .entry(key)
                    .or_insert_with(|| new(key))
                    .paths
                    .push(dir);
            }
        }
    }
    out.extend(groups.into_values());
}

pub(super) fn discover(apps: &[Win32AppInfo], out: &mut Vec<Candidate>) {
    let bases: BTreeSet<_> = ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .collect();
    sdk(apps, windows_kits(&bases), out);
    python(apps, bases, out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn sdk_registry_roots_and_version_tokens_have_fixed_layouts() {
        for path in [
            r"E:\Windows Kits\10",
            r"C:\Program Files (x86)\Windows Kits\10\",
        ] {
            assert_eq!(kit_root(path).as_deref(), Some(Path::new(path)));
        }
        for path in [
            r"C:\",
            r".\Windows Kits\10",
            r"\\host\share\Windows Kits\10",
            r"D:\project\Windows Kits\10",
            r"E:\Windows Kits\10\..\bin",
        ] {
            assert!(kit_root(path).is_none(), "{path}");
        }
        for bad in [
            "10.1.26100.0",
            "10.0.26100",
            r"10.0.26100.0\bin",
            "10.0.026100.0",
        ] {
            assert!(sdk_version(bad).is_none(), "{bad}");
        }
        assert!(sdk_registration("Windows SDK AddOn", "Microsoft Corporation").is_none());
    }

    #[test]
    fn sdk_groups_servicing_entries_and_infers_only_complete_builds() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("dism-sdk-{}-{nonce:x}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for build in ["19041", "22621", "26100"] {
            for (dir, marker) in [
                ("Include", r"um\Windows.h"),
                ("Lib", r"um\x64\kernel32.lib"),
            ] {
                let path = root.join(dir).join(format!("10.0.{build}.0")).join(marker);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, b"marker").unwrap();
            }
        }
        fs::create_dir_all(root.join(r"bin\10.0.16299.0")).unwrap();
        fs::create_dir_all(root.join(r"Include\10.0.22000.0")).unwrap();
        fs::create_dir_all(root.join(r"References\10.0.26100.0")).unwrap();
        let apps = ["9457", "7705"].map(|revision| Win32AppInfo {
            id: revision.into(),
            display_name: format!(
                "Windows Software Development Kit - Windows 10.0.26100.{revision}"
            ),
            publisher: "Microsoft Corporation".into(),
            display_version: format!("10.1.26100.{revision}"),
            install_location: root.to_string_lossy().into_owned(),
            key_name: String::new(),
            install_date: String::new(),
            uninstall_string: String::new(),
            quiet_uninstall_string: String::new(),
            estimated_size_bytes: 0,
            scope: "system_x86".into(),
            is_msi: false,
        });
        let mut rows = Vec::new();
        sdk(&apps, BTreeSet::from([root.clone()]), &mut rows);
        assert_eq!(
            rows.iter().map(|r| r.version.as_str()).collect::<Vec<_>>(),
            ["10.0.19041.0", "10.0.22621.0", "10.0.26100.0"]
        );
        assert_eq!(rows[2].app_ids, ["9457", "7705"]);
        assert_eq!(rows[2].paths.len(), 3);
        assert!(rows
            .iter()
            .all(|row| row.paths.iter().all(|path| path.ends_with(&row.version))));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn python_uses_release_names_and_default_interpreter_directories() {
        for (label, arch) in [("64-bit", "x64"), ("32-bit", "x86"), ("ARM64", "arm64")] {
            assert_eq!(
                python_registration(&format!("Python 3.12.6 ({label})"), PSF),
                Some(([3, 12, 6], arch))
            );
        }
        for name in [
            "Python Launcher",
            "Python 3.7.0 (Anaconda3 5.3.1 64-bit)",
            "Python 3.12.6 Documentation (64-bit)",
            "Python 3.13.0rc1 (64-bit)",
        ] {
            assert!(python_registration(name, PSF).is_none(), "{name}");
        }
        assert!(python_registration("Python 3.12.6 (64-bit)", "Another vendor").is_none());
        assert_eq!(core_series("3.10-32"), Some([3, 10]));
        assert_eq!(core_series("3.12-arm64"), Some([3, 12]));
        assert!(core_series("3.12-anaconda").is_none());
        let root = PathBuf::from(r"C:\Users\test\AppData\Local\Programs\Python");
        let dirs: Vec<_> = python_dirs(&BTreeSet::from([root.clone()]), [3, 12]).collect();
        assert_eq!(
            dirs,
            ["Python312", "Python312-32", "Python312-arm64"].map(|name| root.join(name))
        );
    }

    #[test]
    fn architecture_is_read_from_the_executable() {
        let mut data = [0; 70];
        data[..2].copy_from_slice(b"MZ");
        data[60] = 64;
        data[64..68].copy_from_slice(b"PE\0\0");
        for (code, arch) in [
            (0x8664_u16, Some("x64")),
            (0x014c, Some("x86")),
            (0xaa64, Some("arm64")),
            (0, None),
        ] {
            data[68..].copy_from_slice(&code.to_le_bytes());
            assert_eq!(machine(&mut Cursor::new(data)), arch);
        }
        data[60] = 255;
        assert_eq!(machine(&mut Cursor::new(data)), None);
    }
}
