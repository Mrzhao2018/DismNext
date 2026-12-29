//! Read-only system diagnostics. NTFS allocation, registration evidence and
//! DISM estimates have different scopes. Do not add them together.
mod component;
mod installer;

pub use crate::app_space::system::{Area, Location, Usage};
pub use component::{ComponentAnalysis, ComponentStatus};
pub use installer::{InstallerLinks, ProductLink};

use crate::drivers::{diagnostic_driver_metadata, DriverCleanupStatus, DriverPackageInfo};
use crate::scan_progress::{ScanPhase, ScanProgress};
use anyhow::Result;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Serialize)]
pub struct SystemSpaceReport {
    pub usage: Usage,
    pub component: ComponentAnalysis,
    pub installer: InstallerLinks,
    pub drivers: Vec<DriverLink>,
}

/// OEM packages with a measured folder. Missing evidence means unknown,
/// never inactive. No registry paths or hardware identifiers are exposed.
#[derive(Debug, Serialize)]
pub struct DriverLink {
    pub folder: String,
    pub published_name: String,
    pub original_name: String,
    pub provider: String,
    pub version: String,
    pub newer_version: Option<String>,
    pub status: DriverCleanupStatus,
}

fn driver_locations(usage: &Usage) -> impl Iterator<Item = &Location> {
    usage
        .areas
        .iter()
        .filter(|a| a.id == "drivers")
        .flat_map(|a| &a.locations)
        .filter(|row| row.key == "package")
}

fn verified_driver_folders(usage: &Usage) -> HashSet<String> {
    let mut folders = HashMap::new();
    for row in driver_locations(usage) {
        if let Some(name) = row.path.file_name().and_then(|s| s.to_str()) {
            // Fully shared packages can have zero exclusive bytes.
            folders
                .entry(name.to_ascii_lowercase())
                .and_modify(|valid| *valid = false)
                .or_insert(!row.partial && row.allocated_bytes.is_some());
        }
    }
    folders
        .into_iter()
        .filter_map(|(name, valid)| valid.then_some(name))
        .collect()
}

fn link_drivers(usage: &Usage, records: Vec<DriverPackageInfo>) -> Vec<DriverLink> {
    let mut by_folder = HashMap::new();
    for record in records {
        by_folder
            .entry(record.repo_folder.to_ascii_lowercase())
            .and_modify(|entry| *entry = None)
            .or_insert(Some(record));
    }
    driver_locations(usage)
        .filter_map(|row| {
            let folder = row.path.file_name()?.to_str()?;
            let info = by_folder.remove(&folder.to_ascii_lowercase())??;
            Some(DriverLink {
                folder: folder.to_owned(),
                published_name: info.published_name,
                original_name: info.original_name,
                provider: info.provider,
                version: info.version,
                newer_version: info.newer_version,
                status: info.cleanup_status,
            })
        })
        .collect()
}

/// Fixed roots only. The component query never requests elevation.
pub fn scan_system_space(progress: &ScanProgress) -> Result<SystemSpaceReport> {
    progress.check()?;
    let usage = crate::app_space::system::measure(progress)?;
    progress.check()?;
    progress.set_phase(ScanPhase::Inventory, None);
    let installer = installer::inspect(progress)?;
    let verified = verified_driver_folders(&usage);
    let drivers = link_drivers(&usage, diagnostic_driver_metadata(progress, &verified)?);
    progress.check()?;
    progress.set_phase(ScanPhase::ComponentStore, None);
    let component = component::analyze(progress)?;
    progress.check()?;
    progress.set_phase(ScanPhase::Finishing, None);
    Ok(SystemSpaceReport {
        usage,
        component,
        installer,
        drivers,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metadata(folder: &str, published: &str, status: DriverCleanupStatus) -> DriverPackageInfo {
        serde_json::from_value(serde_json::json!({
            "published_name": published, "original_name": "display.inf",
            "provider": "Example", "version": "1.0", "newer_version": "2.0",
            "class_name": "Display", "class_guid": "", "date": "", "signer_name": "",
            "repo_folder": folder, "repo_path": "", "size_bytes": 0,
            "is_outdated_duplicate": true, "cleanup_status": status,
        }))
        .unwrap()
    }

    fn measured(area: &str, key: &str, folders: &[&str]) -> Usage {
        let repo = std::path::Path::new(r"X:\Windows\System32\DriverStore\FileRepository");
        Usage {
            allocated_bytes: Some(0),
            shared_bytes: Some(0),
            file_count: 0,
            hard_link_aliases: 0,
            partial: false,
            areas: vec![Area {
                id: area.into(),
                allocated_bytes: Some(0),
                exclusive_bytes: Some(0),
                shared_bytes: Some(0),
                cross_category_bytes: Some(0),
                partial: false,
                locations: folders
                    .iter()
                    .map(|name| Location {
                        key: key.into(),
                        path: repo.join(name),
                        allocated_bytes: Some(0),
                        partial: false,
                    })
                    .collect(),
            }],
        }
    }

    #[test]
    fn only_complete_unambiguous_package_measurements_support_version_comparison() {
        let mut usage = measured(
            "drivers",
            "package",
            &["Valid", "same", "SAME", "partial", "unknown"],
        );
        usage.areas[0].locations[3].partial = true;
        usage.areas[0].locations[4].allocated_bytes = None;
        assert_eq!(
            verified_driver_folders(&usage),
            HashSet::from(["valid".to_string()])
        );
    }

    #[test]
    fn links_only_measured_packages_by_full_folder_name_ignoring_case() {
        let folder = "Display.INF_amd64_abc123";
        let record = metadata(
            "display.inf_amd64_ABC123",
            "oem8.inf",
            DriverCleanupStatus::InUse,
        );
        for usage in [
            measured("downloads", "package", &[folder]),
            measured("drivers", "other", &[folder]),
            measured(
                "drivers",
                "package",
                &["display.inf_amd64_abc1234", "display.inf_amd64_abc12"],
            ),
        ] {
            assert!(link_drivers(&usage, vec![record.clone()]).is_empty());
        }
        let usage = measured("drivers", "package", &["unregistered.inf_amd64_x", folder]);
        let links = link_drivers(&usage, vec![record]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].folder, folder);
        assert_eq!(links[0].published_name, "oem8.inf");
        assert_eq!(links[0].status, DriverCleanupStatus::InUse);
        assert_eq!(links[0].newer_version.as_deref(), Some("2.0"));
    }

    #[test]
    fn conflicting_metadata_is_omitted_and_unknown_status_is_not_promoted() {
        let usage = measured(
            "drivers",
            "package",
            &["display.inf_amd64_a", "display.inf_amd64_b"],
        );
        let mut records = vec![
            metadata(
                "display.inf_amd64_a",
                "oem1.inf",
                DriverCleanupStatus::Candidate,
            ),
            metadata(
                "DISPLAY.INF_AMD64_A",
                "oem2.inf",
                DriverCleanupStatus::InUse,
            ),
            metadata(
                "display.inf_amd64_b",
                "oem3.inf",
                DriverCleanupStatus::Unknown,
            ),
        ];
        for _ in 0..2 {
            let links = link_drivers(&usage, records.clone());
            assert_eq!(links.len(), 1);
            assert_eq!(links[0].published_name, "oem3.inf");
            assert_eq!(links[0].status, DriverCleanupStatus::Unknown);
            records.reverse();
        }
    }

    #[test]
    fn cancelled_scan_never_enters_diagnostics() {
        let progress = ScanProgress::default();
        progress.cancel();
        assert!(scan_system_space(&progress)
            .unwrap_err()
            .is::<crate::scan_progress::ScanCancelled>());
    }
}
