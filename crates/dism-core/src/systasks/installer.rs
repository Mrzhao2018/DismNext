//! Read-only inventory. Absence of a reference does not imply a disposable package.
use crate::catalog::LocalizedText;
use crate::fmt_bytes;
use crate::win_util::{has_reparse_point_in_ancestors, FILE_ATTRIBUTE_REPARSE_POINT};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use winreg::enums::{HKEY_LOCAL_MACHINE, HKEY_USERS, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};
use winreg::RegKey;

const USER_DATA: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InstallerCacheStatus {
    pub package_count: usize,
    pub package_bytes: u64,
    pub registry_complete: bool,
    pub directory_complete: bool,
    pub unmatched_count: Option<usize>,
    pub unmatched_bytes: Option<u64>,
}

impl InstallerCacheStatus {
    pub(crate) fn summary(&self) -> LocalizedText {
        let count = self.package_count;
        let size = fmt_bytes(self.package_bytes);
        let mut zh = format!("已统计 {count} 个 MSI / MSP 文件，共 {size}。");
        let mut en = format!("Measured {count} MSI / MSP files ({size}). ");
        if !self.directory_complete {
            zh.push_str("目录读取不完整。");
            en.push_str("Directory scan incomplete. ");
        }
        if !self.registry_complete {
            zh.push_str("注册表读取不完整。");
            en.push_str("Registry scan incomplete. ");
        }
        if let (Some(n), Some(bytes)) = (self.unmatched_count, self.unmatched_bytes) {
            let size = fmt_bytes(bytes);
            zh.push_str(&format!("其中 {n} 个（{size}）未匹配到注册表引用。"));
            en.push_str(&format!(
                "{n} ({size}) had no matching registry reference. "
            ));
        }
        zh.push_str("仅供查看，修复、更新或卸载应用仍可能需要这些文件。");
        en.push_str("Read-only. Repairs, updates and uninstalls may need these files.");
        LocalizedText { zh, en }
    }
}

pub(super) fn measure() -> InstallerCacheStatus {
    let directory = crate::system_tools::windows_dir().map(|root| root.join("Installer"));
    let refs = registry_references();
    let Ok(directory) = directory else {
        return InstallerCacheStatus {
            registry_complete: refs.is_ok(),
            ..Default::default()
        };
    };
    inventory(&directory, refs)
}

fn inventory(path: &Path, references: io::Result<HashSet<String>>) -> InstallerCacheStatus {
    let mut status = InstallerCacheStatus {
        registry_complete: references.is_ok(),
        ..Default::default()
    };
    if has_reparse_point_in_ancestors(path, true) {
        return status;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return status;
    };
    status.directory_complete = true;
    let mut unmatched = (0, 0);
    for entry in entries {
        let Ok(entry) = entry else {
            status.directory_complete = false;
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !is_package(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            status.directory_complete = false;
            continue;
        };
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            status.directory_complete = false;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        status.package_count += 1;
        status.package_bytes += meta.len();
        if references.as_ref().is_ok_and(|refs| !refs.contains(&name)) {
            unmatched.0 += 1;
            unmatched.1 += meta.len();
        }
    }
    if status.directory_complete && status.registry_complete {
        status.unmatched_count = Some(unmatched.0);
        status.unmatched_bytes = Some(unmatched.1);
    }
    status
}

// Missing optional values/keys are normal. A failure to enumerate or read
// an existing entry invalidates *all* unmatched counts, including in reports.
fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn visit_children(key: &RegKey, mut visit: impl FnMut(RegKey) -> io::Result<()>) -> io::Result<()> {
    for name in key.enum_keys() {
        visit(key.open_subkey_with_flags(name?, KEY_READ)?)?;
    }
    Ok(())
}

fn is_package(name: &str) -> bool {
    name.ends_with(".msi") || name.ends_with(".msp")
}

fn record_tokens(raw: &str, refs: &mut HashSet<String>) {
    for part in raw.split(['"', ';', ',']) {
        let name = part
            .trim()
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if is_package(&name) {
            refs.insert(name);
        }
    }
}

fn collect_local_package(key: &RegKey, refs: &mut HashSet<String>) -> io::Result<()> {
    if let Some(path) = optional(key.get_value::<String, _>("LocalPackage"))? {
        record_tokens(&path, refs);
    }
    Ok(())
}

fn collect_sources(root: &RegKey, path: &str, refs: &mut HashSet<String>) -> io::Result<()> {
    let Some(parent) = optional(root.open_subkey_with_flags(path, KEY_READ))? else {
        return Ok(());
    };
    visit_children(&parent, |child| {
        if let Some(src) = optional(child.open_subkey_with_flags("SourceList", KEY_READ))? {
            if let Some(name) = optional(src.get_value::<String, _>("PackageName"))? {
                record_tokens(&name, refs);
            }
            if let Some(net) = optional(src.open_subkey_with_flags("Net", KEY_READ))? {
                for pair in net.enum_values() {
                    record_tokens(&crate::evaluator::reg_value_to_string(&pair?.1), refs);
                }
            }
        }
        Ok(())
    })
}

fn registry_references() -> io::Result<HashSet<String>> {
    let mut refs = HashSet::new();
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let data = hklm.open_subkey_with_flags(USER_DATA, KEY_READ)?;
    visit_children(&data, |user| {
        if let Some(products) = optional(user.open_subkey_with_flags("Products", KEY_READ))? {
            visit_children(&products, |product| {
                if let Some(props) =
                    optional(product.open_subkey_with_flags("InstallProperties", KEY_READ))?
                {
                    collect_local_package(&props, &mut refs)?;
                }
                if let Some(patches) =
                    optional(product.open_subkey_with_flags("Patches", KEY_READ))?
                {
                    visit_children(&patches, |patch| collect_local_package(&patch, &mut refs))?;
                }
                Ok(())
            })?;
        }
        if let Some(patches) = optional(user.open_subkey_with_flags("Patches", KEY_READ))? {
            visit_children(&patches, |patch| {
                collect_local_package(&patch, &mut refs)?;
                if let Some(props) =
                    optional(patch.open_subkey_with_flags("InstallProperties", KEY_READ))?
                {
                    collect_local_package(&props, &mut refs)?;
                }
                Ok(())
            })?;
        }
        Ok(())
    })?;
    // Auxiliary source names alone cannot establish a usable Installer database.
    if refs.is_empty() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    for kind in ["Products", "Patches"] {
        collect_sources(
            &hklm,
            &format!(r"SOFTWARE\Classes\Installer\{kind}"),
            &mut refs,
        )?;
    }
    let hku = RegKey::predef(HKEY_USERS);
    for sid in hku.enum_keys() {
        let sid = sid?;
        for kind in ["Products", "Patches"] {
            collect_sources(
                &hku,
                &format!(r"{sid}\Software\Microsoft\Installer\{kind}"),
                &mut refs,
            )?;
        }
    }
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        let path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
        if let Some(uninstall) = optional(hklm.open_subkey_with_flags(path, KEY_READ | view))? {
            visit_children(&uninstall, |app| {
                for name in ["UninstallString", "ModifyPath", "InstallSource"] {
                    if let Some(value) = optional(app.get_value::<String, _>(name))? {
                        record_tokens(&value, &mut refs);
                    }
                }
                Ok(())
            })?;
        }
    }
    Ok(refs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventory_never_reports_unmatched_files_after_a_read_error() {
        let root = std::env::temp_dir().join(format!("dismnext-installer-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("a.MSI"), b"app").unwrap();
        fs::write(root.join("b.msp"), b"patch").unwrap();
        fs::write(root.join("notes.txt"), b"ignored").unwrap();
        let mut refs = HashSet::new();
        record_tokens(r#""C:\Windows\Installer\A.msi""#, &mut refs);
        let status = inventory(&root, Ok(refs.clone()));
        assert!(status.registry_complete && status.directory_complete);
        assert_eq!((status.package_count, status.package_bytes), (2, 8));
        assert_eq!(
            (status.unmatched_count, status.unmatched_bytes),
            (Some(1), Some(5))
        );
        let partial = inventory(&root, Err(io::ErrorKind::PermissionDenied.into()));
        assert!(!partial.registry_complete && partial.directory_complete);
        assert_eq!((partial.package_count, partial.package_bytes), (2, 8));
        assert_eq!(
            (partial.unmatched_count, partial.unmatched_bytes),
            (None, None)
        );
        assert!(partial.summary().zh.contains("注册表读取不完整"));
        assert!(!partial.summary().en.contains("no matching"));
        let missing = inventory(&root.join("absent"), Ok(refs));
        assert!(missing.registry_complete && !missing.directory_complete);
        assert_eq!(
            (missing.unmatched_count, missing.unmatched_bytes),
            (None, None)
        );
        assert!(optional::<()>(Err(io::ErrorKind::PermissionDenied.into())).is_err());
        assert!(optional::<()>(Err(io::ErrorKind::NotFound.into()))
            .unwrap()
            .is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
