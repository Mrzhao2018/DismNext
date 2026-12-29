//! Read-only NTFS accounting for the built-in application profiles.
//! Paths shown in the output are labels, never a list of cleanup candidates.
mod profiles;
pub(crate) mod system;
#[cfg(test)]
mod tests;

use crate::disk_allocation::{AllocationScan, FileAllocation};
use crate::duplicate_recycle::FileIdentity;
use crate::file_stamp::open_for_verification;
use crate::scan_progress::{ScanPhase, ScanProgress};
use crate::win_util::{
    has_reparse_point_in_ancestors, is_local_drive_path, normalize_win_path,
    FILE_ATTRIBUTE_REPARSE_POINT,
};
use anyhow::Result;
use rayon::prelude::*;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf, Prefix};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
    FILE_LIST_DIRECTORY, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

#[derive(Debug, Serialize)]
pub struct AppSpaceReport<K = Category> {
    pub apps: Vec<AppSpaceApp<K>>,
    /// Deduplicated across all applications. Includes shared_bytes once.
    pub allocated_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    pub file_count: usize,
    pub hard_link_aliases: usize,
    pub partial: bool,
}

#[derive(Debug, Serialize)]
pub struct AppSpaceApp<K = Category> {
    pub id: String,
    pub name: String,
    /// Footprint of this app, including every shared file it references once.
    pub allocated_bytes: Option<u64>,
    /// Sum of the location rows plus cross_category_bytes.
    pub exclusive_bytes: Option<u64>,
    /// Exclusive files whose names span multiple categories of this app.
    /// These are not attributed to any one location.
    pub cross_category_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    pub partial: bool,
    pub rule_ids: Vec<String>,
    pub locations: Vec<AppSpaceLocation<K>>,
}

#[derive(Debug, Serialize)]
pub struct AppSpaceLocation<K = Category> {
    pub path: PathBuf,
    pub category: K,
    /// This row's contribution to exclusive_bytes, excluding other rows.
    pub allocated_bytes: Option<u64>,
    pub partial: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Install,
    Data,
    Cache,
    Update,
    Runtime,
    Protected,
}

struct Profile<K = Category> {
    id: &'static str,
    name: &'static str,
    rule_ids: Vec<&'static str>,
    roots: Vec<Root<K>>,
    partial: bool,
}

struct Root<K = Category> {
    path: PathBuf,
    category: K,
}

// Only trusted, in-crate profiles can choose a root or assign a grouping key.
// The walker and file-identity accounting are identical for both reports.
trait Group: Copy + Ord + std::hash::Hash {
    fn classify(id: &str, root: &Root<Self>, relative: &Path) -> Option<(Self, PathBuf)>;
    fn track_top_level(_id: &str) -> bool {
        false
    }
    fn separate_locations(self) -> bool {
        false
    }
}

impl Group for Category {
    fn classify(id: &str, root: &Root<Self>, relative: &Path) -> Option<(Self, PathBuf)> {
        profiles::classify(id, root, relative)
    }
}

fn skip_attrs(attrs: u32) -> bool {
    attrs
        & (FILE_ATTRIBUTE_REPARSE_POINT
            | FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        != 0
}

fn safe_root(path: &Path) -> bool {
    matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
        && is_local_drive_path(path)
        && path.file_name().is_some()
        && !path.components().any(|part| match part {
            Component::ParentDir => true,
            Component::Normal(name) => {
                let text = name.to_string_lossy();
                text.contains([':', '*', '?']) || text.ends_with(['.', ' '])
            }
            _ => false,
        })
        && !has_reparse_point_in_ancestors(path, true)
}

/// Only compiled-in profiles supply scan roots. Callers cannot provide paths.
pub fn scan_app_space(progress: &ScanProgress) -> Result<AppSpaceReport> {
    scan_app_space_with_hints(progress, &[])
}

/// Package names are discovery hints only. Profiles validate them before use.
pub fn scan_app_space_with_hints(
    progress: &ScanProgress,
    package_hints: &[String],
) -> Result<AppSpaceReport> {
    progress.check()?;
    progress.set_phase(ScanPhase::Walking, None);
    scan_profiles(profiles::discover(progress, package_hints)?, progress)
}

#[derive(Clone, Copy)]
struct Claim {
    app: usize,
    root: usize,
    location: usize,
}

struct Location<K> {
    app: usize,
    row: AppSpaceLocation<K>,
}

struct LinkedFile {
    bytes: u64,
    expected: u32,
    observed: u32,
    changed: bool,
    locations: Vec<usize>,
}

#[derive(Clone, Default)]
struct AppTotals {
    shared: u64,
    cross_category: u64,
}

struct Inventory<K = Category> {
    locations: Vec<Location<K>>,
    location_ids: HashMap<(usize, K, PathBuf), usize>,
    links: HashMap<FileIdentity, LinkedFile>,
    file_count: usize,
    aliases: usize,
    shared: u64,
    app_totals: Vec<AppTotals>,
}

impl<K> Default for Inventory<K> {
    fn default() -> Self {
        Self {
            locations: Vec::new(),
            location_ids: HashMap::new(),
            links: HashMap::new(),
            file_count: 0,
            aliases: 0,
            shared: 0,
            app_totals: Vec::new(),
        }
    }
}

impl<K: Group> Inventory<K> {
    fn location(&mut self, app: usize, category: K, path: &Path) -> usize {
        *self
            .location_ids
            .entry((app, category, normalize_win_path(path)))
            .or_insert_with(|| {
                let id = self.locations.len();
                self.locations.push(Location {
                    app,
                    row: AppSpaceLocation {
                        path: path.to_owned(),
                        category,
                        allocated_bytes: None,
                        partial: false,
                    },
                });
                id
            })
    }

    fn record(&mut self, ids: &[usize], reading: Option<FileAllocation>) {
        let Some(reading) = reading else {
            for &id in ids {
                self.locations[id].row.partial = true;
            }
            return;
        };
        for &id in ids {
            self.locations[id].row.allocated_bytes.get_or_insert(0);
        }
        let Some(key) = reading.linked else {
            self.charge(ids, reading.bytes, false);
            return;
        };
        // Defer attribution until every root has been measured. An alias
        // discovered in a later app or category can change the classification.
        let group = self.links.entry(key).or_insert_with(|| LinkedFile {
            bytes: reading.bytes,
            expected: reading.link_count,
            observed: 0,
            changed: false,
            locations: Vec::new(),
        });
        group.observed += 1;
        if group.bytes != reading.bytes
            || group.expected != reading.link_count
            || group.observed > group.expected
        {
            group.changed = true;
            group.bytes = group.bytes.min(reading.bytes);
        }
        for &id in ids {
            if !group.locations.contains(&id) {
                group.locations.push(id);
            }
        }
    }

    fn charge(&mut self, ids: &[usize], bytes: u64, incomplete_links: bool) {
        self.file_count += 1;
        let first = &self.locations[ids[0]];
        if incomplete_links || ids.iter().any(|&id| self.locations[id].app != first.app) {
            self.shared += bytes;
            for (i, &id) in ids.iter().enumerate() {
                let app = self.locations[id].app;
                if !ids[..i]
                    .iter()
                    .any(|&previous| self.locations[previous].app == app)
                {
                    self.app_totals[app].shared += bytes;
                }
            }
        } else if ids.len() > 1
            && (first.row.category.separate_locations()
                || ids
                    .iter()
                    .any(|&id| self.locations[id].row.category != first.row.category))
        {
            // Every link belongs to this app, but no single category owns it.
            self.app_totals[first.app].cross_category += bytes;
        } else {
            // All names belong to one app and category. Attribute the file
            // once, independent of iteration order or Rayon scheduling.
            let &id = ids
                .iter()
                .min_by_key(|&&id| &self.locations[id].row.path)
                .unwrap();
            *self.locations[id].row.allocated_bytes.get_or_insert(0) += bytes;
        }
    }

    fn finish(
        mut self,
        profiles: Vec<Profile<K>>,
        progress: &ScanProgress,
    ) -> Result<AppSpaceReport<K>> {
        for group in std::mem::take(&mut self.links).into_values() {
            progress.check()?;
            if group.changed {
                for &id in &group.locations {
                    self.locations[id].row.partial = true;
                }
            }
            self.aliases += group.observed as usize - 1;
            self.charge(
                &group.locations,
                group.bytes,
                group.changed || group.observed != group.expected,
            );
        }
        let mut rows: Vec<Vec<AppSpaceLocation<K>>> = profiles.iter().map(|_| Vec::new()).collect();
        for Location { app, mut row } in self.locations {
            if !row.partial {
                row.allocated_bytes.get_or_insert(0);
            }
            rows[app].push(row);
        }
        let mut partial = false;
        let mut apps = Vec::new();
        for (index, (profile, mut locations)) in profiles.into_iter().zip(rows).enumerate() {
            progress.check()?;
            locations.sort_by(|a, b| {
                b.allocated_bytes
                    .cmp(&a.allocated_bytes)
                    .then(a.category.cmp(&b.category))
                    .then(a.path.cmp(&b.path))
            });
            let app_partial = profile.partial || locations.iter().any(|r| r.partial);
            partial |= app_partial;
            let totals = &self.app_totals[index];
            let exclusive = locations
                .iter()
                .filter_map(|r| r.allocated_bytes)
                .reduce(|a, b| a + b)
                .map(|bytes| bytes + totals.cross_category);
            apps.push(AppSpaceApp {
                id: profile.id.to_owned(),
                name: profile.name.to_owned(),
                allocated_bytes: exclusive.map(|bytes| bytes + totals.shared),
                exclusive_bytes: exclusive,
                cross_category_bytes: exclusive.map(|_| totals.cross_category),
                shared_bytes: exclusive.map(|_| totals.shared),
                partial: app_partial,
                rule_ids: profile.rule_ids.into_iter().map(str::to_owned).collect(),
                locations,
            });
        }
        let known = !partial || apps.iter().any(|app| app.allocated_bytes.is_some());
        let exclusive = apps
            .iter()
            .filter_map(|app| app.exclusive_bytes)
            .sum::<u64>();
        progress.check()?;
        Ok(AppSpaceReport {
            apps,
            allocated_bytes: known.then_some(exclusive + self.shared),
            shared_bytes: known.then_some(self.shared),
            file_count: self.file_count,
            hard_link_aliases: self.aliases,
            partial,
        })
    }
}

// A claim is tied to the path by which the walk entered the root. This
// preserves relative classification across case aliases and overlapping roots.
type Scope = std::sync::Arc<Vec<(Claim, PathBuf)>>;

fn directory(path: &Path) -> std::io::Result<(fs::File, FileIdentity)> {
    let handle = open_for_verification(
        path,
        true,
        FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
    )?;
    let meta = handle.metadata()?;
    if !meta.is_dir() || skip_attrs(meta.file_attributes()) {
        return Err(ErrorKind::InvalidData.into());
    }
    let id = FileIdentity::read(&handle)?;
    Ok((handle, id))
}

struct Walker<'a, K> {
    profiles: &'a [Profile<K>],
    progress: &'a ScanProgress,
    roots: HashMap<FileIdentity, Vec<Claim>>,
    visited: HashSet<FileIdentity>,
    inventory: Inventory<K>,
}

impl<K: Group> Walker<'_, K> {
    fn flush(&mut self, scope: &Scope, batch: &mut Vec<(PathBuf, u32)>) -> Result<()> {
        const MIN_CHUNK: usize = 128;
        let measure = |(path, attrs): &(PathBuf, u32)| {
            self.progress.check()?;
            let reading = AllocationScan::measure_file_with_links(path, *attrs);
            self.progress.file_processed();
            Ok(reading)
        };
        // Rayon cannot split a batch into two chunks below this threshold.
        let readings: Result<Vec<_>> = if batch.len() < 2 * MIN_CHUNK {
            batch.iter().map(measure).collect()
        } else {
            batch
                .par_iter()
                .with_min_len(MIN_CHUNK)
                .map(measure)
                .collect()
        };
        let mut ids = Vec::with_capacity(scope.len());
        for ((path, _), reading) in batch.drain(..).zip(readings?) {
            self.progress.check()?;
            self.classify_locations(scope, &path, &mut ids)?;
            self.inventory.record(&ids, reading);
        }
        Ok(())
    }

    fn classify_locations(
        &mut self,
        scope: &Scope,
        path: &Path,
        ids: &mut Vec<usize>,
    ) -> Result<()> {
        ids.clear();
        for (claim, base) in scope.iter() {
            let profile = &self.profiles[claim.app];
            let root = &profile.roots[claim.root];
            let relative = path.strip_prefix(base)?;
            let location = match K::classify(profile.id, root, relative) {
                Some((category, dir))
                    if dir.components().all(|c| matches!(c, Component::Normal(_)))
                        && relative
                            .parent()
                            .is_some_and(|parent| parent.starts_with(&dir)) =>
                {
                    self.inventory
                        .location(claim.app, category, &root.path.join(dir))
                }
                Some(_) => {
                    self.inventory.locations[claim.location].row.partial = true;
                    claim.location
                }
                None => claim.location,
            };
            if !ids.contains(&location) {
                ids.push(location);
            }
        }
        Ok(())
    }

    fn incomplete(&mut self, scope: &Scope, path: &Path, is_dir: bool) -> Result<()> {
        // The classifier expects a file. A neutral leaf includes the unreadable
        // directory in its parent components, without opening or reporting a file.
        let child;
        let path = if is_dir {
            child = path.join("_");
            &child
        } else {
            path
        };
        let mut ids = Vec::with_capacity(scope.len());
        self.classify_locations(scope, path, &mut ids)?;
        self.inventory.record(&ids, None);
        Ok(())
    }

    fn walk(&mut self, root: PathBuf, expected: FileIdentity) -> Result<()> {
        let owners = &self.roots[&expected];
        let track_top_level = owners
            .iter()
            .any(|claim| K::track_top_level(self.profiles[claim.app].id));
        let mut dirs = vec![(
            root.clone(),
            Scope::new(owners.iter().map(|c| (*c, root.clone())).collect()),
        )];
        let mut batch = Vec::with_capacity(512);
        while let Some((dir, mut scope)) = dirs.pop() {
            self.progress.check()?;
            if !safe_root(&dir) {
                self.incomplete(&scope, &dir, true)?;
                continue;
            }
            let Ok((_pin, key)) = directory(&dir) else {
                self.incomplete(&scope, &dir, true)?;
                continue;
            };
            if dir == root && key != expected {
                self.incomplete(&scope, &dir, true)?;
                continue;
            }
            if !self.visited.insert(key) {
                continue;
            }
            if let Some(claims) = self.roots.get(&key) {
                // Deepest root wins within one app. For a root also claimed
                // by another app keep both owners, even for a single-link file.
                let mut current = scope
                    .iter()
                    .filter(|(owner, _)| !claims.iter().any(|claim| claim.app == owner.app))
                    .cloned()
                    .collect::<Vec<_>>();
                current.extend(claims.iter().map(|claim| (*claim, dir.clone())));
                scope = Scope::new(current);
            }
            let Ok(listing) = fs::read_dir(&dir) else {
                self.incomplete(&scope, &dir, true)?;
                continue;
            };
            if track_top_level && dir.parent() == Some(&root) {
                // Retain empty package directories as measured zero, too.
                self.classify_locations(&scope, &dir.join("_"), &mut Vec::new())?;
            }
            for entry in listing {
                self.progress.check()?;
                let Ok(entry) = entry else {
                    self.incomplete(&scope, &dir, true)?;
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
                    self.incomplete(
                        &scope,
                        &entry.path(),
                        entry.file_type().is_ok_and(|ty| ty.is_dir()),
                    )?;
                    continue;
                };
                let attrs = meta.file_attributes();
                if skip_attrs(attrs) {
                    self.incomplete(&scope, &entry.path(), meta.is_dir())?;
                } else if meta.is_dir() {
                    dirs.push((entry.path(), scope.clone()));
                } else if meta.is_file() {
                    batch.push((entry.path(), attrs));
                    if batch.len() == 512 {
                        self.flush(&scope, &mut batch)?;
                    }
                }
            }
            if !batch.is_empty() {
                self.flush(&scope, &mut batch)?;
            }
        }
        Ok(())
    }
}

fn scan_profiles(profiles: Vec<Profile>, progress: &ScanProgress) -> Result<AppSpaceReport> {
    let mut report = scan_grouped(profiles, progress)?;
    progress.set_phase(ScanPhase::Finishing, None);
    report.apps.retain(|app| !app.locations.is_empty());
    report.apps.sort_by_key(|app| Reverse(app.exclusive_bytes));
    Ok(report)
}

fn scan_grouped<K: Group>(
    mut profiles: Vec<Profile<K>>,
    progress: &ScanProgress,
) -> Result<AppSpaceReport<K>> {
    let mut inventory = Inventory {
        app_totals: vec![AppTotals::default(); profiles.len()],
        ..Inventory::default()
    };
    let mut roots: HashMap<FileIdentity, Vec<Claim>> = HashMap::new();
    let mut paths = Vec::new();
    for (app, profile) in profiles.iter_mut().enumerate() {
        for (root, spec) in profile.roots.iter().enumerate() {
            progress.check()?;
            if !safe_root(&spec.path) {
                profile.partial = true;
                continue;
            }
            match spec.path.symlink_metadata() {
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Ok(m) if m.is_dir() && !skip_attrs(m.file_attributes()) => {}
                _ => {
                    profile.partial = true;
                    continue;
                }
            }
            let location = inventory.location(app, spec.category, &spec.path);
            let Some(id) = directory(&spec.path)
                .ok()
                .filter(|_| AllocationScan::require_ntfs(&spec.path).is_ok())
                .map(|(_, id)| id)
            else {
                inventory.locations[location].row.partial = true;
                continue;
            };
            roots.entry(id).or_default().push(Claim {
                app,
                root,
                location,
            });
            paths.push((spec.path.clone(), id));
        }
    }
    // Starting from outer roots lets nested claims be resolved in a single
    // traversal. A readable child can still be visited if its parent failed.
    paths.sort_by_key(|(path, _)| path.components().count());
    let mut walker = Walker {
        profiles: &profiles,
        progress,
        roots,
        visited: HashSet::new(),
        inventory,
    };
    for (path, id) in paths {
        progress.check()?;
        if !walker.visited.contains(&id) {
            walker.walk(path, id)?;
        }
    }
    walker.inventory.finish(profiles, progress)
}
