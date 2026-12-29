//! Read-only Windows space accounting. The bases come from Windows, never
//! from a caller or environment variable. All areas share one NTFS inventory.
use super::{scan_grouped, Group, Profile, Root};
use crate::scan_progress::{ScanPhase, ScanProgress};
use crate::system_tools::{system32_dir, windows_dir};
use anyhow::Result;
use serde::Serialize;
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{FOLDERID_ProgramData, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

#[cfg(test)]
mod tests;

const OTA: &str = r"NVIDIA Corporation\NVIDIA app\UpdateFramework\ota-artifacts";
const DOWNLOADER: &str = r"NVIDIA Corporation\Downloader";

#[derive(Debug, Serialize)]
pub struct Usage {
    pub allocated_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    pub file_count: usize,
    pub hard_link_aliases: usize,
    pub partial: bool,
    pub areas: Vec<Area>,
}

#[derive(Debug, Serialize)]
pub struct Area {
    pub id: String,
    /// None with partial=false means absent. None with partial=true is unknown.
    pub allocated_bytes: Option<u64>,
    pub exclusive_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    pub cross_category_bytes: Option<u64>,
    pub partial: bool,
    pub locations: Vec<Location>,
}

#[derive(Debug, Serialize)]
pub struct Location {
    pub key: String,
    pub path: PathBuf,
    pub allocated_bytes: Option<u64>,
    pub partial: bool,
}

fn program_data() -> Option<PathBuf> {
    let raw = unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramData, KF_FLAG_DEFAULT, None) }.ok()?;
    let path = PathBuf::from(OsString::from_wide(unsafe { raw.as_wide() }));
    unsafe { CoTaskMemFree(Some(raw.0.cast())) };
    Some(path)
}

pub fn measure(progress: &ScanProgress) -> Result<Usage> {
    progress.check()?;
    measure_at(
        progress,
        windows_dir().ok().as_deref(),
        system32_dir().ok().as_deref(),
        program_data().as_deref(),
    )
}

fn profile(id: &'static str, base: Option<&Path>, suffixes: &[&str]) -> Profile<&'static str> {
    let category = if id == "winsxs" {
        "components"
    } else {
        "other"
    };
    Profile {
        id,
        name: id,
        rule_ids: vec![],
        roots: base
            .into_iter()
            .flat_map(|base| {
                suffixes.iter().map(move |suffix| Root {
                    path: base.join(suffix),
                    category,
                })
            })
            .collect(),
        partial: base.is_none(),
    }
}

fn measure_at(
    progress: &ScanProgress,
    windows: Option<&Path>,
    system32: Option<&Path>,
    data: Option<&Path>,
) -> Result<Usage> {
    progress.check()?;
    progress.set_phase(ScanPhase::Walking, None);
    let profiles = vec![
        profile("winsxs", windows, &["WinSxS"]),
        profile("installer", windows, &["Installer"]),
        profile(
            "assembly",
            windows,
            &["assembly", r"Microsoft.NET\assembly"],
        ),
        profile("drivers", system32, &[r"DriverStore\FileRepository"]),
        profile("downloads", data, &[OTA, DOWNLOADER]),
    ];
    let report = scan_grouped(profiles, progress)?;
    let areas = report
        .apps
        .into_iter()
        .map(|app| Area {
            id: app.id,
            allocated_bytes: app.allocated_bytes,
            exclusive_bytes: app.exclusive_bytes,
            shared_bytes: app.shared_bytes,
            cross_category_bytes: app.cross_category_bytes,
            partial: app.partial,
            locations: app
                .locations
                .into_iter()
                .map(|row| Location {
                    key: row.category.to_owned(),
                    path: row.path,
                    allocated_bytes: row.allocated_bytes,
                    partial: row.partial,
                })
                .collect(),
        })
        .collect();
    progress.check()?;
    Ok(Usage {
        allocated_bytes: report.allocated_bytes,
        shared_bytes: report.shared_bytes,
        file_count: report.file_count,
        hard_link_aliases: report.hard_link_aliases,
        partial: report.partial,
        areas,
    })
}

impl Group for &'static str {
    fn track_top_level(id: &str) -> bool {
        id == "drivers"
    }

    fn separate_locations(self) -> bool {
        // A file linked into two DriverStore packages belongs to neither
        // package alone, even though both rows use the same display key.
        self == "package"
    }

    fn classify(id: &str, root: &Root<Self>, relative: &Path) -> Option<(Self, PathBuf)> {
        let dir = relative.parent()?.iter().next();
        if id == "drivers" {
            return Some(("package", PathBuf::from(dir?)));
        }
        let first = dir
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let key = match id {
            "winsxs" => match first.as_str() {
                "manifests" => "manifests",
                "backup" => "backup",
                "temp" => "temp",
                _ => return None,
            },
            "installer" if first == "$patchcache$" => "baseline",
            "installer" => {
                let extension = relative.extension()?.to_str()?;
                let key = if extension.eq_ignore_ascii_case("msi") {
                    "msi"
                } else if extension.eq_ignore_ascii_case("msp") {
                    "msp"
                } else {
                    return None;
                };
                return Some((key, PathBuf::new()));
            }
            "assembly" => match first.as_str() {
                "gac" | "gac_32" | "gac_64" | "gac_msil" => "gac",
                "temp" | "tmp" => "temp",
                n if n.starts_with("nativeimages_") => "native",
                _ => return None,
            },
            "downloads" => {
                let legacy = root.path.ends_with("Downloader");
                if !legacy && first != "grd" {
                    return None;
                }
                let name = relative.file_name()?.to_str()?.to_ascii_lowercase();
                if !crate::cleaner::is_driver_package(&name) {
                    return None;
                }
                if legacy {
                    return Some(("driver_download", PathBuf::new()));
                }
                "driver_download"
            }
            _ => return None,
        };
        Some((key, PathBuf::from(dir?)))
    }
}
