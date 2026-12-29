//! Read-only inventory of primary packages in the native WindowsApps directory.
//! A directory (including one identified by a CSV hint) is never proof of registration.
mod measure;
mod registration;

use crate::appx::{classify_appx, list_appx_packages, AppxCategory};
use crate::scan_progress::{ScanPhase, ScanProgress};
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, normalize_win_path,
    FILE_ATTRIBUTE_REPARSE_POINT,
};
use anyhow::{ensure, Context, Result};
use measure::Measurement;
pub(crate) use registration::ensure_removable;
use registration::{Registration, Registrations};
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

#[derive(Default, Debug, Serialize)]
pub struct WindowsAppsReport {
    pub groups: Vec<WindowsAppsGroup>,
    pub allocated_bytes: Option<u64>,
    pub install_bytes: Option<u64>,
    pub user_data_bytes: Option<u64>,
    pub update_bytes: Option<u64>,
    pub file_count: usize,
    pub hard_link_aliases: usize,
    pub partial: bool,
    pub current_user_checked: bool,
    pub all_users_checked: bool,
    pub directory_listed: bool,
    pub hints_matched: usize,
}

#[derive(Default, Debug, Serialize)]
pub struct WindowsAppsGroup {
    pub name: String,
    pub family_name: String,
    pub versions: Vec<WindowsAppsVersion>,
    pub multi_version: bool,
    pub allocated_bytes: Option<u64>,
    pub install_bytes: Option<u64>,
    pub user_data_bytes: Option<u64>,
    pub update_bytes: Option<u64>,
    pub partial: bool,
}

#[derive(Debug, Serialize)]
pub struct WindowsAppsVersion {
    pub package_full_name: String,
    pub version: String,
    pub arch: String,
    pub install_location: PathBuf,
    pub allocated_bytes: Option<u64>,
    pub exclusive_bytes: Option<u64>,
    pub partial: bool,
    pub current_user: Option<bool>,
    pub other_users: Option<bool>,
    pub staged: Option<bool>,
    pub framework: bool,
    pub non_removable: bool,
    pub dependents: Vec<String>,
    pub protected: bool,
    pub can_manage: bool,
}

// Strictly parse a single main/framework package leaf. Resource IDs, bundles,
// paths, shell syntax and version overflow cannot become scan targets.
struct Identity<'a> {
    name: &'a str,
    family: String,
    version: &'a str,
    numbers: [u16; 4],
    arch: &'a str,
}

fn valid_family(name: &str, publisher: &str) -> bool {
    (3..=50).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
        && publisher.len() == 13
        && publisher.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Path hints only. Neither folder name proves a user's package registration.
pub(crate) fn family_folder_name(family: &str) -> Option<&str> {
    let (name, publisher) = family.split_once('_')?;
    valid_family(name, publisher).then_some(name)
}

pub(crate) fn package_folder_name(full: &str) -> Option<&str> {
    identity(full).map(|id| id.name)
}

fn identity(full: &str) -> Option<Identity<'_>> {
    if full.len() > 128 {
        return None;
    }
    let mut parts = full.split('_');
    let name = parts.next()?;
    let version = parts.next()?;
    let arch = parts.next()?;
    let resource = parts.next()?;
    let publisher = parts.next()?;
    if parts.next().is_some()
        || !resource.is_empty()
        || !valid_family(name, publisher)
        || !matches!(
            arch.to_ascii_lowercase().as_str(),
            "x64" | "x86" | "arm" | "arm64" | "neutral" | "x86a64"
        )
    {
        return None;
    }
    let mut fields = version.split('.');
    let mut numbers = [0; 4];
    for part in &mut numbers {
        let value = fields.next()?;
        if value.len() > 5 || !value.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *part = value.parse().ok()?;
    }
    fields.next().is_none().then(|| Identity {
        name,
        family: format!("{name}_{publisher}"),
        version,
        numbers,
        arch,
    })
}

fn safe_root(path: &Path) -> bool {
    is_local_drive_path(path)
        && path.file_name().is_some()
        && !path.components().any(|p| p == Component::ParentDir)
        && !has_reparse_point_in_ancestors(path, true)
}

fn ordinary_dir(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

fn add(total: &mut Option<u64>, value: Option<u64>) {
    if let Some(bytes) = value {
        *total.get_or_insert(0) += bytes;
    }
}

struct Candidate {
    full: String,
    registration: Option<Registration>,
}

fn discover(
    root: &Path,
    registrations: Registrations,
    hints: &[String],
    report: &mut WindowsAppsReport,
    progress: &ScanProgress,
) -> Result<Vec<Candidate>> {
    let mut packages: BTreeMap<String, Candidate> = BTreeMap::new();
    let allowed = safe_root(root);
    if let Some(entries) = allowed.then_some(root).and_then(|p| fs::read_dir(p).ok()) {
        report.directory_listed = true;
        for entry in entries {
            progress.check()?;
            let Ok(entry) = entry else {
                report.directory_listed = false;
                continue;
            };
            let Some(full) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if identity(&full).is_some() {
                if !ordinary_dir(&entry.path()) {
                    report.directory_listed = false;
                    continue;
                }
                packages.insert(
                    full.to_ascii_lowercase(),
                    Candidate {
                        full,
                        registration: None,
                    },
                );
            }
        }
    }
    // Hints can only add a currently existing child of this fixed root. Never
    // trust a path, size, version order or user status from the export.
    if allowed {
        let mut matched = HashSet::new();
        for full in hints {
            progress.check()?;
            if identity(full).is_none() || !ordinary_dir(&root.join(full)) {
                continue;
            }
            let key = full.to_ascii_lowercase();
            matched.insert(key.clone());
            packages.entry(key).or_insert_with(|| Candidate {
                full: full.clone(),
                registration: None,
            });
        }
        report.hints_matched = matched.len();
    }
    for package in registrations.packages {
        progress.check()?;
        let full = &package.full_name;
        if identity(full).is_none() {
            continue;
        }
        let key = full.to_ascii_lowercase();
        if package.install_location.is_empty()
            || normalize_win_path(Path::new(&package.install_location))
                != normalize_win_path(&root.join(full))
        {
            continue;
        }
        packages.insert(
            key,
            Candidate {
                full: full.clone(),
                registration: Some(package),
            },
        );
    }
    let mut rows: Vec<_> = packages.into_values().collect();
    rows.sort_by_cached_key(|row| {
        let id = identity(&row.full).expect("validated package name");
        (
            id.family.to_ascii_lowercase(),
            id.arch.to_ascii_lowercase(),
            Reverse(id.numbers),
        )
    });
    Ok(rows)
}

pub fn scan_windows_apps(
    progress: &ScanProgress,
    package_hints: &[String],
) -> Result<WindowsAppsReport> {
    progress.check()?;
    ensure!(
        package_hints.len() <= 4096 && package_hints.iter().all(|p| p.len() <= 128),
        "Too many or oversized package hints"
    );
    let root = std::env::var_os("ProgramW6432")
        .or_else(|| std::env::var_os("ProgramFiles"))
        .map(PathBuf::from)
        .context("Program Files unavailable")?
        .join("WindowsApps");
    ensure!(
        is_local_drive_path(&root) && !root.components().any(|p| p == Component::ParentDir),
        "Invalid WindowsApps location"
    );
    let local = std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Packages"));
    let mut registrations = registration::query(progress).unwrap_or_default();
    progress.check()?;
    let mut available = HashMap::new();
    for pkg in list_appx_packages() {
        // If deployment services are unavailable, the existing picker can
        // still locate some packages. No removal is offered in this mode.
        if !registrations.current_user_checked && !registrations.all_users_checked {
            registrations.packages.push(Registration {
                full_name: pkg.package_full_name,
                install_location: pkg.install_location,
                current_user: None,
                other_users: None,
                staged: None,
                framework: pkg.category == AppxCategory::Framework,
                non_removable: false,
                dependents: Vec::new(),
            });
        } else if !pkg.protected {
            available.insert(pkg.package_full_name, PathBuf::from(pkg.install_location));
        }
    }
    inventory(
        &root,
        local.as_deref(),
        registrations,
        package_hints,
        &available,
        progress,
    )
}

fn inventory(
    root: &Path,
    local: Option<&Path>,
    registrations: Registrations,
    hints: &[String],
    available: &HashMap<String, PathBuf>,
    progress: &ScanProgress,
) -> Result<WindowsAppsReport> {
    let mut report = WindowsAppsReport {
        current_user_checked: registrations.current_user_checked,
        all_users_checked: registrations.all_users_checked,
        ..Default::default()
    };
    let rows = discover(root, registrations, hints, &mut report, progress)?;
    report.partial = !report.current_user_checked || !report.directory_listed;
    let mut meter = Measurement::default();
    for Candidate { full, registration } in rows {
        progress.check()?;
        let id = identity(&full).expect("validated package name");
        if !report
            .groups
            .last()
            .is_some_and(|g| g.family_name.eq_ignore_ascii_case(&id.family))
        {
            report.groups.push(WindowsAppsGroup {
                name: id.name.to_owned(),
                family_name: id.family,
                ..Default::default()
            });
        }
        let group = report.groups.last_mut().unwrap();
        let path = root.join(&full);
        let usage = meter.measure(&path, progress)?;
        add(&mut group.install_bytes, usage.accounted_bytes);
        group.partial |= usage.partial;
        let reg = registration.as_ref();
        let can_manage = reg.is_some_and(Registration::permits_removal)
            && report.current_user_checked
            && ordinary_dir(&path)
            && safe_root(&path)
            && available
                .get(&full)
                .is_some_and(|p| normalize_win_path(p) == normalize_win_path(&path));
        let framework = reg.is_some_and(|r| r.framework)
            || classify_appx(id.name, "") == AppxCategory::Framework;
        group.multi_version |= group
            .versions
            .last()
            .is_some_and(|v| v.arch.eq_ignore_ascii_case(id.arch) && v.version != id.version);
        group.versions.push(WindowsAppsVersion {
            version: id.version.to_owned(),
            arch: id.arch.to_ascii_lowercase(),
            package_full_name: full,
            install_location: path,
            allocated_bytes: usage.allocated_bytes,
            exclusive_bytes: usage.exclusive_bytes,
            partial: usage.partial,
            current_user: reg.map_or(report.current_user_checked.then_some(false), |r| {
                r.current_user
            }),
            other_users: reg.and_then(|r| r.other_users),
            staged: reg.and_then(|r| r.staged),
            framework,
            non_removable: reg.is_some_and(|r| r.non_removable),
            dependents: registration.map(|r| r.dependents).unwrap_or_default(),
            protected: !can_manage,
            can_manage,
        });
    }

    // User data belongs to a family, not a version or architecture. Attribute
    // all binaries first, then count each user's family directory exactly once.
    let local = local.filter(|dir| safe_root(dir));
    for group in &mut report.groups {
        progress.check()?;
        if let Some(base) = local {
            let data = base.join(&group.family_name);
            let mut buckets = FamilyData::default();
            buckets.collect(&data, 0, &mut meter, progress)?;
            group.user_data_bytes = buckets.data.or((!buckets.partial).then_some(0));
            group.update_bytes = buckets.updates.or((!buckets.partial).then_some(0));
            group.partial |= buckets.partial;
        } else {
            group.partial = true;
        }
        for value in [
            group.install_bytes,
            group.user_data_bytes,
            group.update_bytes,
        ] {
            add(&mut group.allocated_bytes, value);
        }
        add(&mut report.install_bytes, group.install_bytes);
        add(&mut report.user_data_bytes, group.user_data_bytes);
        add(&mut report.update_bytes, group.update_bytes);
        add(&mut report.allocated_bytes, group.allocated_bytes);
        report.partial |= group.partial;
    }
    progress.check()?;
    progress.set_phase(ScanPhase::Finishing, None);
    report.groups.sort_by_key(|g| Reverse(g.allocated_bytes));
    report.file_count = meter.file_count;
    report.hard_link_aliases = meter.hard_link_aliases;
    Ok(report)
}

#[derive(Default)]
struct FamilyData {
    data: Option<u64>,
    updates: Option<u64>,
    partial: bool,
}

fn update_folder(name: &str) -> bool {
    name == "windows-updates"
        || name
            .strip_prefix("codex-windows-runtime-framework-")
            .is_some_and(|id| id.len() == 6 && id.bytes().all(|c| c.is_ascii_alphanumeric()))
}

impl FamilyData {
    // Split only the known shallow update locations out of the family tree.
    // Files elsewhere (including arbitrary user downloads) remain user data.
    fn collect(
        &mut self,
        dir: &Path,
        level: u8,
        meter: &mut Measurement,
        progress: &ScanProgress,
    ) -> Result<()> {
        if has_reparse_point_in_ancestors(dir, true) {
            self.partial = true;
            return Ok(());
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) if level == 0 && e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(_) => {
                self.partial = true;
                return Ok(());
            }
        };
        let mut paths = Vec::new();
        for entry in entries {
            progress.check()?;
            match entry {
                Ok(e) => paths.push(e.path()),
                Err(_) => self.partial = true,
            }
        }
        paths.sort();
        for path in paths {
            progress.check()?;
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            if ((level == 0 && name == "localcache") || (level == 1 && update_folder(&name)))
                && ordinary_dir(&path)
            {
                self.collect(&path, level + 1, meter, progress)?;
                continue;
            }
            let is_update = level == 2
                && matches!(
                    name.rsplit_once('.'),
                    Some((_, "msix" | "msixbundle" | "appx" | "appxbundle"))
                )
                && path.symlink_metadata().is_ok_and(|m| m.is_file());
            let usage = meter.measure(&path, progress)?;
            self.partial |= usage.partial;
            add(
                if is_update {
                    &mut self.updates
                } else {
                    &mut self.data
                },
                usage.accounted_bytes,
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const MAIN: &str = "Example.App_3.2.1.0_x64__123456789abcd";

    #[test]
    fn hints_are_bounded_package_leaves_not_paths_or_resources() {
        assert_eq!(identity(MAIN).unwrap().numbers, [3, 2, 1, 0]);
        for bad in [
            format!(r"..\{MAIN}"),
            format!(r"C:\{MAIN}"),
            format!("{MAIN}:ads"),
            MAIN.replace("3.2.1.0", "3.2.1.65536"),
            MAIN.replace("__", "_fr_"),
            MAIN.replace("__", "_~_"),
            MAIN.replace("x64", "x*"),
            MAIN.replace("3.2", "3.+2"),
            MAIN.replace("App", "App/Bad"),
            MAIN.replace("123456789abcd", ""),
        ] {
            assert!(identity(&bad).is_none(), "{bad}");
        }
        assert!(scan_windows_apps(&ScanProgress::default(), &vec![String::new(); 4097]).is_err());
    }

    #[test]
    fn hints_cannot_confer_management_or_merge_architectures_or_publishers() {
        let root =
            std::env::temp_dir().join(format!("dismnext-appx-groups-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let other_arch = MAIN.replace("x64", "x86").replace("3.2", "1.0");
        let publisher = MAIN.replace("123456789abcd", "abcdefghijklm");
        for pkg in [MAIN, &other_arch, &publisher] {
            fs::create_dir(root.join(pkg)).unwrap();
        }
        let local = root.join("profile");
        let family = local.join("Example.App_123456789abcd");
        let runtime = family.join(r"LocalCache\codex-windows-runtime-framework-abc123");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(runtime.join("test.msix"), vec![1; 8192]).unwrap();
        fs::write(runtime.join("keep.db"), vec![2; 8192]).unwrap();
        let available = HashMap::from([
            (MAIN.to_owned(), root.join(MAIN)),
            (other_arch.clone(), root.join(&other_arch)),
        ]);
        let registrations = Registrations {
            current_user_checked: true,
            all_users_checked: false,
            packages: vec![Registration {
                full_name: MAIN.to_owned(),
                install_location: root.join(MAIN).to_string_lossy().into_owned(),
                current_user: Some(true),
                other_users: None,
                staged: None,
                framework: false,
                non_removable: false,
                dependents: vec![],
            }],
        };
        let report = inventory(
            &root,
            Some(&local),
            registrations,
            &[
                MAIN.to_owned(),
                MAIN.to_lowercase(),
                MAIN.replace("3.2", "9.9"),
                r"..\bad".into(),
            ],
            &available,
            &ScanProgress::default(),
        )
        .unwrap();
        assert_eq!(report.hints_matched, 1);
        assert_eq!(report.groups.len(), 2);
        assert!(report.groups.iter().all(|g| !g.multi_version));
        let group = report
            .groups
            .iter()
            .find(|g| g.versions.len() == 2)
            .unwrap();
        assert_eq!(group.versions.iter().filter(|v| v.can_manage).count(), 1);
        let x86 = group.versions.iter().find(|v| v.arch == "x86").unwrap();
        assert!(x86.protected && !x86.can_manage && x86.other_users.is_none());
        assert_eq!(report.file_count, 2);
        assert!(report.update_bytes.unwrap() > 0 && report.user_data_bytes.unwrap() > 0);
        assert_eq!(
            report.allocated_bytes.unwrap(),
            report.update_bytes.unwrap() + report.user_data_bytes.unwrap()
        );
        fs::remove_dir_all(root).unwrap();
    }
}
