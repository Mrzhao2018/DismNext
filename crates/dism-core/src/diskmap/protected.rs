use crate::win_util::{in_read_only_system_store, normalize_win_path, windows_dir_or_default};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Protects volume roots, shared top-level folders, and core Windows subtrees.
pub fn is_protected_recycle_target(target: &Path) -> bool {
    is_protected_location(target)
        || target
            .canonicalize()
            .is_ok_and(|path| is_protected_location(&path))
}

/// Purely lexical checks for path hints. Mutations must also check the actual target.
pub(crate) fn is_protected_location(target: &Path) -> bool {
    static PROTECTED: OnceLock<(Vec<PathBuf>, Vec<PathBuf>)> = OnceLock::new();
    let (roots, trees) = PROTECTED.get_or_init(|| {
        let windows = windows_dir_or_default();
        let drive = windows.ancestors().last().unwrap_or(&windows);
        let mut trees = vec![
            windows.join("System32"),
            windows.join("SysWOW64"),
            windows.join("WinSxS"),
            windows.join("Servicing"),
            windows.join("INF"),
            windows.join("Fonts"),
            windows.join("SystemApps"),
            windows.join("Microsoft.NET"),
            windows.join("Boot"),
            windows.join("Recovery"),
            drive.join("Boot"),
            drive.join("Recovery"),
            drive.join("Program Files").join("WindowsApps"),
        ];
        for var in ["ProgramW6432", "ProgramFiles"] {
            if let Some(pf) = std::env::var_os(var).filter(|value| !value.is_empty()) {
                trees.push(PathBuf::from(pf).join("WindowsApps"));
            }
        }
        let mut roots = vec![
            windows.clone(),
            drive.join("Users"),
            drive.join("Program Files"),
            drive.join("Program Files (x86)"),
            drive.join("ProgramData"),
        ];
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            roots.push(PathBuf::from(program_files).join("Common Files"));
        }
        roots.extend(
            [
                "ProgramFiles",
                "ProgramFiles(x86)",
                "ProgramW6432",
                "ProgramData",
                "USERPROFILE",
                "LOCALAPPDATA",
                "APPDATA",
            ]
            .into_iter()
            .filter_map(std::env::var_os)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from),
        );
        (
            roots.iter().map(|path| normalize_win_path(path)).collect(),
            trees.iter().map(|path| normalize_win_path(path)).collect(),
        )
    });
    let raw = target.as_os_str().to_string_lossy();
    let path = normalize_win_path(target);
    (raw.len() == 2 && raw.ends_with(':'))
        || (path.has_root() && path.parent().is_none())
        || roots.contains(&path)
        || in_read_only_system_store(&path)
        || trees.iter().any(|tree| path.starts_with(tree))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assembly_stores_are_protected_at_directory_and_file_boundaries() {
        let windows = windows_dir_or_default();
        for tail in [
            "assembly",
            r"ASSEMBLY\GAC_32\fake.dll",
            r"Temp\..\assembly\NativeImages_v4.0.30319_64\fake.ni.dll",
            r"assembly\temp",
            r"assembly\tmp\sample.tmp",
            r"Microsoft.NET\assembly\GAC_MSIL\fake.dll",
        ] {
            let path = windows.join(tail);
            assert!(is_protected_location(&path));
            assert!(is_protected_recycle_target(&path));
        }
        assert!(!is_protected_location(&windows.join("AssemblyOther")));
        assert!(!is_protected_location(&windows.join(r"Temp\assembly")));
    }

    #[test]
    fn installer_tree_is_protected_even_outside_cleanup_rules() {
        let windows = windows_dir_or_default();
        for path in [
            "Installer",
            r"INSTALLER\sample.msi",
            r"Installer\sub\sample.msp",
        ] {
            assert!(is_protected_recycle_target(&windows.join(path)));
        }
        assert!(!is_protected_recycle_target(&windows.join("InstallerTest")));
    }
}
