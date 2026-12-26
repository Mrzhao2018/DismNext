//! Version hints only. A matching filename does not establish package authenticity.
use std::path::Path;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
use winreg::RegKey;

pub(super) type Version = [u16; 4];

const RUNTIME: &str = "OpenAI.CodexPrimaryRuntime.v";
const RUNTIME_PUBLISHER: &str = "3k8sg7r9htsxt";

fn number(value: &str) -> Option<u16> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn four_parts(value: &str, delimiter: char) -> Option<Version> {
    let mut parts = value.split(delimiter);
    let mut version = [0; 4];
    for field in &mut version {
        let part = parts.next()?;
        if part.len() > 1 && part.starts_with('0') {
            return None;
        }
        *field = number(part)?;
    }
    (version[0] != 0 && parts.next().is_none()).then_some(version)
}

fn driver_version(value: &str) -> Option<Version> {
    let (major, minor) = value.split_once('.')?;
    if major.len() != 3 || major.starts_with('0') || minor.len() != 2 {
        return None;
    }
    Some([number(major)?, number(minor)?, 0, 0])
}

pub(super) fn driver_package(name: &str) -> Option<Version> {
    let (version, target) = name.split_once('-')?;
    let target = target
        .strip_prefix("notebook-")
        .or_else(|| target.strip_prefix("desktop-"))?;
    let suffix = target.strip_prefix("win10-win11-64bit-international-dch-whql")?;
    if !matches!(suffix, "-g.exe" | ".exe") {
        return None;
    }
    driver_version(version)
}

pub(super) fn nvapp_package(name: &str) -> Option<Version> {
    let (version, build) = name
        .strip_prefix("NvidiaAppSetupInt_x86_")?
        .strip_suffix(".exe")?
        .split_once("_OFFICIAL_")?;
    if build.len() != 6 || !build.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    four_parts(version, '.')
}

pub(super) fn runtime_package(name: &str) -> Option<Version> {
    four_parts(name.strip_prefix(RUNTIME)?.strip_suffix(".msix")?, '-')
}

fn nvidia_display_version(component: &str) -> Option<String> {
    const PREFIX: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{B2FE1952-0186-46C3-BAEC-A80AA35AC5B8}_Display.";
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(format!("{PREFIX}{component}"), KEY_READ | KEY_WOW64_64KEY)
        .ok()?;
    let publisher: String = key.get_value("Publisher").ok()?;
    if publisher != "NVIDIA Corporation" {
        return None;
    }
    key.get_value("DisplayVersion").ok()
}

pub(super) fn installed_driver() -> Option<Version> {
    driver_version(&nvidia_display_version("Driver")?)
}

pub(super) fn installed_nvapp() -> Option<Version> {
    four_parts(&nvidia_display_version("NvApp")?, '.')
}

pub(super) fn installed_runtime() -> Option<Version> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "x86",
        _ => return None,
    };
    crate::appx::list_appx_packages()
        .into_iter()
        .filter(|p| p.publisher_id == RUNTIME_PUBLISHER && p.arch == arch)
        .filter_map(|p| {
            let embedded = four_parts(p.name.strip_prefix(RUNTIME)?, '-')?;
            let version = four_parts(&p.version, '.')?;
            let full_name = format!("{}_{}_{arch}__{RUNTIME_PUBLISHER}", p.name, p.version);
            (version == embedded
                && p.package_full_name == full_name
                && Path::new(&p.install_location).is_dir())
            .then_some(version)
        })
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn driver_uses_the_display_version_not_the_launcher_version() {
        let name = "617.14-notebook-win10-win11-64bit-international-dch-whql-g.exe";
        assert_eq!(driver_package(name), Some([617, 14, 0, 0]));
        assert_eq!(
            driver_package("582.03-desktop-win10-win11-64bit-international-dch-whql.exe"),
            Some([582, 3, 0, 0])
        );
        for bad in ["617.1", "61.14", "617.140", "+17.14", r"..\617.14"] {
            assert_eq!(driver_package(&name.replace("617.14", bad)), None);
        }
        assert_eq!(driver_package(&name.replace("notebook", "other")), None);
        assert_eq!(driver_package(&format!("{name}.part")), None);
    }

    #[test]
    fn nvapp_requires_the_official_build_suffix_and_exact_version() {
        let name = "NvidiaAppSetupInt_x86_11.0.9.603_OFFICIAL_14A103.exe";
        assert_eq!(nvapp_package(name), Some([11, 0, 9, 603]));
        for bad in ["11.0.9", "11..9.603", "11.0.9.65536", "11.0.9.603.0"] {
            assert_eq!(nvapp_package(&name.replace("11.0.9.603", bad)), None);
        }
        assert_eq!(nvapp_package(&name.replace("14A103", "14Z103")), None);
        assert_eq!(nvapp_package(&name.replace("OFFICIAL", "BETA")), None);
        assert_eq!(nvapp_package(&format!(r"C:\cache\{name}")), None);
    }

    #[test]
    fn runtime_requires_a_versioned_framework_filename() {
        let name = "OpenAI.CodexPrimaryRuntime.v26-1218-836-0.msix";
        assert_eq!(runtime_package(name), Some([26, 1218, 836, 0]));
        for bad in [
            "26.1218.836.0",
            "26-1218-836",
            "26-1218-836-+0",
            "26-1218-836-0/0",
        ] {
            assert_eq!(runtime_package(&name.replace("26-1218-836-0", bad)), None);
        }
        assert_eq!(runtime_package("prepared.msix"), None);
        assert_eq!(runtime_package(&format!("{name}.tmp")), None);
        assert_eq!(runtime_package(&format!("../{name}")), None);
    }
}
