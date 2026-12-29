//! A selection gets one navigation hint. Never open, canonicalize, enumerate
//! or execute anything at the supplied path. A rule still needs a real preview.
use super::compare::related_rule;
use crate::catalog::{CleanupRule, LocalizedText};
use crate::diskmap::is_protected_location;
use crate::sysinfo::SystemInfo;
use crate::win_util::{normalize_win_path, windows_dir_or_default};
use crate::windows_apps::{family_folder_name, package_folder_name};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiskAdvice {
    Unknown,
    Protected,
    Windows,
    Installer,
    WindowsApps { package_name: Option<String> },
    PackageData { package_name: Option<String> },
    Component { label: &'static str },
    Installed,
    Rule { id: String, name: LocalizedText },
}

fn root(name: &str) -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os(name)?);
    path.is_absolute().then(|| normalize_win_path(&path))
}

fn component(relative: &Path) -> Option<&'static str> {
    for (base, label) in [
        (r"windows kits\10", "Windows SDK"),
        ("dotnet", ".NET"),
        (r"nvidia gpu computing toolkit\cuda", "CUDA Toolkit"),
        (r"nvidia\cudnn", "cuDNN"),
    ] {
        if relative.starts_with(base) {
            return Some(label);
        }
    }
    let series = relative.iter().next()?.to_str()?.strip_prefix("python")?;
    ((2..=3).contains(&series.len()) && series.bytes().all(|b| b.is_ascii_digit()))
        .then_some("Python")
}

pub fn advise_path(raw: &str, rules: &[CleanupRule], sys: &SystemInfo) -> DiskAdvice {
    use DiskAdvice::*;
    let bare = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    // Do not treat UNC/device paths, traversal or NTFS streams as local hints.
    if bare.len() > 32767 * 4
        || !bare.get(..3).is_some_and(|s| {
            s.as_bytes()[0].is_ascii_alphabetic() && (s.ends_with(":\\") || s.ends_with(":/"))
        })
        || bare[3..].contains([':', '*', '?', '\0', '\u{fffd}'])
        || bare[3..]
            .split(['\\', '/'])
            .any(|s| s.ends_with(['.', ' ']))
        || !sys
            .fixed_drives
            .iter()
            .any(|d| d.trim_end_matches('\\').eq_ignore_ascii_case(&bare[..2]))
    {
        return Unknown;
    }

    let selected = Path::new(bare);
    let path = normalize_win_path(selected);
    let windows = normalize_win_path(&windows_dir_or_default());
    if path.starts_with(windows.join("installer")) {
        return Installer;
    }
    let native = root("ProgramW6432").or_else(|| root("ProgramFiles"));
    if let Some(base) = native
        .as_ref()
        .map(|p| p.join("windowsapps"))
        .filter(|p| path.starts_with(p))
    {
        let package_name = selected
            .iter()
            .nth(base.iter().count())
            .and_then(|name| name.to_str())
            .and_then(package_folder_name)
            .map(str::to_owned);
        return WindowsApps { package_name };
    }
    if is_protected_location(&path) {
        return Protected;
    }

    let mut installed = false;
    for base in [native, root("ProgramFiles(x86)")].into_iter().flatten() {
        if let Ok(relative) = path.strip_prefix(base) {
            if let Some(label) = component(relative) {
                return Component { label };
            }
            installed = true;
        }
    }
    let local = root("LOCALAPPDATA");
    if let Some(base) = &local {
        if path.starts_with(base.join(r"programs\python")) {
            return Component { label: "Python" };
        }
        installed |= path.starts_with(base.join("programs"));
    }
    // A specific cache (including a packaged app's web cache) is more useful
    // than a generic installation or user-data label.
    if let Some(rule) = related_rule(&path.to_string_lossy(), rules, sys) {
        return Rule {
            id: rule.id.clone(),
            name: rule.name.clone(),
        };
    }
    if let Some(base) = local
        .map(|p| p.join("packages"))
        .filter(|p| path.starts_with(p))
    {
        let package_name = selected
            .iter()
            .nth(base.iter().count())
            .and_then(|name| name.to_str())
            .and_then(family_folder_name)
            .map(str::to_owned);
        return PackageData { package_name };
    }
    if path.starts_with(windows) {
        Windows
    } else if installed {
        Installed
    } else {
        Unknown
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use DiskAdvice::*;

    fn hint(path: &Path) -> DiskAdvice {
        let mut sys = SystemInfo::collect();
        sys.fixed_drives.push(
            path.ancestors()
                .last()
                .unwrap()
                .to_string_lossy()
                .into_owned(),
        );
        advise_path(&path.to_string_lossy(), &[], &sys)
    }

    #[test]
    fn unsafe_ambiguous_or_unrecognized_locations_do_not_get_an_action() {
        let mut sys = SystemInfo::collect();
        sys.fixed_drives = vec![r"Q:\".into()];
        for path in [
            "",
            r"relative\Cache",
            r"\\host\share\Cache",
            r"\\?\UNC\host\share",
            r"\\.\Q:\Cache",
            "Q:",
            r"Q:\Temp\..\Cache",
            r"Q:\Temp\file:stream",
            r"Q:\MyProject\WindowsApps\Cache",
            r"Q:\dotnet\sdk",
            r"C:\Windows\Installer",
        ] {
            assert!(matches!(advise_path(path, &[], &sys), Unknown), "{path}");
        }
    }

    #[test]
    fn installer_and_system_boundaries_are_distinct() {
        let windows = windows_dir_or_default();
        assert!(matches!(
            hint(&windows.join(r"INSTALLER\foo.msi")),
            Installer
        ));
        assert!(matches!(hint(&windows.join("InstallerOther")), Windows));
        assert!(matches!(
            hint(&windows.join(r"System32\foo.dll")),
            Protected
        ));
        assert!(matches!(
            hint(windows.ancestors().last().unwrap()),
            Protected
        ));
    }

    #[test]
    fn package_names_require_valid_folder_identities_under_the_correct_root() {
        let native = root("ProgramW6432")
            .or_else(|| root("ProgramFiles"))
            .unwrap();
        let apps = native.join("WindowsApps");
        let local = root("LOCALAPPDATA").unwrap().join("Packages");
        let package = apps.join(r"Demo.Tools_1.2.3.4_x64__123456789abcd\bin\app.exe");
        assert!(
            matches!(hint(&package), WindowsApps { package_name: Some(name) } if name == "Demo.Tools")
        );
        assert!(matches!(
            hint(&apps.join("Demo.Tools")),
            WindowsApps { package_name: None }
        ));
        assert!(matches!(hint(&native.join("WindowsAppsBackup")), Installed));
        let data = local.join(r"Demo.Tools_123456789abcd\LocalState");
        assert!(
            matches!(hint(&data), PackageData { package_name: Some(name) } if name == "Demo.Tools")
        );
    }

    #[test]
    fn only_standard_component_layouts_get_a_manager_link() {
        let base = root("ProgramFiles").unwrap();
        for (path, expected) in [
            (r"Windows Kits\10\Lib", "Windows SDK"),
            (r"dotnet\shared", ".NET"),
            (r"Python312\python.exe", "Python"),
            (r"NVIDIA GPU Computing Toolkit\CUDA\v12.8", "CUDA Toolkit"),
            (r"NVIDIA\CUDNN\v9.7", "cuDNN"),
        ] {
            assert!(matches!(hint(&base.join(path)), Component { label } if label == expected));
        }
        for unrelated in ["PythonTools", "dotnet-tools", r"NVIDIA\Driver"] {
            assert!(matches!(hint(&base.join(unrelated)), Installed));
        }
    }
}
