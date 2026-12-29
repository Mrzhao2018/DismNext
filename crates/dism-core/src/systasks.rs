use crate::maintenance::{run_system_command, MaintenanceProgress};
use crate::ttl_cache::TtlCache;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::time::Duration;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const COMPACT_OS_KEY: &str = r"SYSTEM\Setup";

mod installer;
pub use installer::InstallerCacheStatus;

#[link(name = "kernel32")]
extern "system" {
    fn MultiByteToWideChar(
        code_page: u32,
        dw_flags: u32,
        lp_multi_byte_str: *const u8,
        cb_multi_byte: i32,
        lp_wide_char_str: *mut u16,
        cch_wide_char: i32,
    ) -> i32;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemTaskStatus {
    pub compact_os_enabled: bool,
    pub compact_os_raw_output: String,
    pub outdated_drivers_count: usize,
    pub outdated_drivers_bytes: u64,
    #[serde(default)]
    pub installer_cache: InstallerCacheStatus,
    // Legacy clients can only represent confirmed orphans. We never claim one.
    pub orphaned_installer_count: usize,
    pub orphaned_installer_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemTaskExecOutcome {
    pub task_id: String,
    pub success: bool,
    pub output: String,
    pub status: SystemTaskStatus,
}

/// Decodes raw stdout/stderr bytes from Windows CLI utilities (`dism`, `pnputil`, `compact`, `vssadmin`),
/// preferring valid UTF-8 and falling back to Windows OEM/ANSI codepage via `MultiByteToWideChar`.
pub fn decode_cmd_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Some(rest) = bytes.strip_prefix(b"\xff\xfe") {
        return decode_utf16le(rest);
    }
    if bytes.len() >= 4 && bytes.len().is_multiple_of(2) {
        let pairs = bytes.as_chunks::<2>().0;
        let high_zeroes = pairs.iter().filter(|pair| pair[1] == 0).count();
        let low_zeroes = pairs.iter().filter(|pair| pair[0] == 0).count();
        if high_zeroes > low_zeroes && high_zeroes * 4 >= bytes.len() / 2 {
            return decode_utf16le(bytes);
        }
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // CP_OEMCP = 1; fallback to CP_ACP = 0
    for cp in [1u32, 0u32] {
        let len = unsafe {
            MultiByteToWideChar(
                cp,
                0,
                bytes.as_ptr(),
                bytes.len() as i32,
                std::ptr::null_mut(),
                0,
            )
        };
        if len > 0 {
            let mut wide = vec![0u16; len as usize];
            let written = unsafe {
                MultiByteToWideChar(
                    cp,
                    0,
                    bytes.as_ptr(),
                    bytes.len() as i32,
                    wide.as_mut_ptr(),
                    len,
                )
            };
            if written > 0 {
                return String::from_utf16_lossy(&wide[..written as usize]);
            }
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

pub(crate) fn decode_utf16le(bytes: &[u8]) -> String {
    let units: Vec<_> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

static COMPACT_OS_CACHE: TtlCache<(bool, String)> = TtlCache::new(Duration::from_secs(30));
static INSTALLER_CACHE: TtlCache<InstallerCacheStatus> = TtlCache::new(Duration::from_secs(30));

pub fn invalidate_systasks_cache() {
    COMPACT_OS_CACHE.invalidate();
    INSTALLER_CACHE.invalidate();
}

/// Reads the Windows CompactOS state (cached for 30 seconds).
pub fn query_compact_os() -> (bool, String) {
    COMPACT_OS_CACHE.get_or_load(query_compact_os_uncached)
}

fn query_compact_os_uncached() -> (bool, String) {
    use windows_sys::Win32::Storage::FileSystem::{WofIsExternalFile, WOF_PROVIDER_FILE};

    let setup = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(COMPACT_OS_KEY, KEY_READ);
    if let Ok(value @ (0 | 1)) = setup.and_then(|key| key.get_value::<u32, _>("Compact")) {
        let enabled = value == 1;
        return (
            enabled,
            format!("CompactOS {}", if enabled { "enabled" } else { "disabled" }),
        );
    }

    // An automatic installation may have no explicit setting. Inspect inbox OS files
    // with WOF and distinguish CompactOS file backing from WIM-backed files.
    if let Ok(system32) = crate::system_tools::system32_dir() {
        let mut observed = false;
        for name in ["shell32.dll", "kernel32.dll", "win32kfull.sys"] {
            let path = system32.join(name);
            let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let (mut external, mut provider) = (0, 0);
            let result = unsafe {
                WofIsExternalFile(
                    wide.as_ptr(),
                    &mut external,
                    &mut provider,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            if result >= 0 {
                observed = true;
                if external != 0 && provider == WOF_PROVIDER_FILE {
                    return (
                        true,
                        "CompactOS enabled (WOF-backed system binaries)".into(),
                    );
                }
            }
        }
        if observed {
            return (
                false,
                "CompactOS disabled (no WOF-backed system binaries detected)".into(),
            );
        }
    }
    (false, "Unable to query CompactOS state".into())
}

/// Windows Installer cache files cannot be classified as disposable.
#[deprecated(note = "Use installer_cache_status() for read-only inventory")]
pub fn find_orphaned_installer_files() -> Vec<(PathBuf, u64)> {
    Vec::new()
}

/// Cached for 30 seconds. This inventory never exposes cleanup targets.
pub fn installer_cache_status() -> InstallerCacheStatus {
    INSTALLER_CACHE.get_or_load(installer::measure)
}

pub fn get_system_task_status() -> SystemTaskStatus {
    let (compact_os_enabled, compact_os_raw_output) = query_compact_os();
    let drivers = crate::drivers::list_drivers();
    let outdated: Vec<_> = drivers.iter().filter(|d| d.is_outdated_duplicate).collect();
    let outdated_drivers_count = outdated.len();
    let outdated_drivers_bytes: u64 = outdated.iter().map(|d| d.size_bytes).sum();

    SystemTaskStatus {
        compact_os_enabled,
        compact_os_raw_output,
        outdated_drivers_count,
        outdated_drivers_bytes,
        installer_cache: installer_cache_status(),
        orphaned_installer_count: 0,
        orphaned_installer_bytes: 0,
    }
}

/// Executes an explicit system maintenance task (requires Administrator privileges).
pub fn run_system_task(task_id: &str) -> Result<SystemTaskExecOutcome> {
    run_system_task_impl(task_id, None)
}

pub fn run_system_task_with_progress(
    task_id: &str,
    progress: &MaintenanceProgress,
) -> Result<SystemTaskExecOutcome> {
    run_system_task_impl(task_id, Some(progress))
}

fn run_system_task_impl(
    task_id: &str,
    progress: Option<&MaintenanceProgress>,
) -> Result<SystemTaskExecOutcome> {
    if let Some(progress) = progress {
        progress.check()?;
    }
    let sys = crate::sysinfo::SystemInfo::collect();
    if !sys.is_admin {
        return Err(anyhow!(
            "System maintenance tasks require Administrator privileges. Please click '一键提权为管理员' first."
        ));
    }

    let output_text = match task_id {
        "compact_os_enable" => exec_cmd("compact.exe", &["/CompactOS:always"], progress)?,
        "compact_os_disable" => exec_cmd("compact.exe", &["/CompactOS:never"], progress)?,
        "component_cleanup" => exec_cmd(
            "dism.exe",
            &[
                "/Online",
                "/Cleanup-Image",
                "/StartComponentCleanup",
                "/NoRestart",
            ],
            progress,
        )?,
        "restore_point_cleanup" => {
            let drive_arg = format!("/for={}", sys.system_drive);
            exec_cmd(
                "vssadmin.exe",
                &["delete", "shadows", &drive_arg, "/oldest", "/quiet"],
                progress,
            )?
        }
        "driver_cleanup" => {
            let drivers = crate::drivers::list_drivers();
            let outdated: Vec<_> = drivers
                .into_iter()
                .filter(|d| d.is_outdated_duplicate)
                .collect();
            if outdated.is_empty() {
                "No outdated duplicate driver packages found.".to_string()
            } else {
                let mut logs = Vec::new();
                for drv in outdated {
                    if let Some(progress) = progress {
                        progress.check()?;
                    }
                    match crate::drivers::delete_driver(&drv.published_name) {
                        Ok(msg) => logs.push(format!(
                            "Deleted {} ({} v{}): {}",
                            drv.published_name,
                            drv.original_name,
                            drv.version,
                            msg.replace('\n', " ")
                        )),
                        Err(e) => logs.push(format!(
                            "Skipped {} ({}): {}",
                            drv.published_name, drv.original_name, e
                        )),
                    }
                }
                logs.join("\n")
            }
        }
        other => return Err(anyhow!("Unknown system task '{}'", other)),
    };

    invalidate_systasks_cache();

    Ok(SystemTaskExecOutcome {
        task_id: task_id.to_string(),
        success: true,
        output: output_text,
        status: get_system_task_status(),
    })
}

fn exec_cmd(
    program: &str,
    args: &[&str],
    progress: Option<&MaintenanceProgress>,
) -> Result<String> {
    let result = run_system_command(program, args, progress)?;
    if result.output.is_empty() {
        Ok(format!(
            "{program} completed cleanly (code {}).",
            result.code
        ))
    } else {
        Ok(result.output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf16_before_utf8() {
        let text = "Windows 资源保护\r\n";
        let wide: Vec<_> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(decode_cmd_output(&wide), text);
        assert_eq!(
            decode_cmd_output(&[b"\xff\xfe".as_slice(), &wide].concat()),
            text
        );
        assert_eq!(decode_cmd_output(text.as_bytes()), text);
    }

    #[test]
    fn test_query_compact_os_and_installer_scan() {
        let (_enabled, raw) = query_compact_os();
        assert!(!raw.is_empty());

        let status = installer_cache_status();
        assert_eq!(
            status.unmatched_count.is_some(),
            status.directory_complete && status.registry_complete
        );
        assert_eq!(
            status.unmatched_count.is_some(),
            status.unmatched_bytes.is_some()
        );
    }
}
