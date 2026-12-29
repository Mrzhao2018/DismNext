//! Read-only attribution for Windows Installer. A missing link says nothing
//! about whether Windows still needs a package for repair, updates or removal.
use crate::duplicate_recycle::FileIdentity;
use crate::file_stamp::open_for_verification;
use crate::scan_progress::ScanProgress;
use crate::win_util::pin_directory;
use anyhow::Result;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
use winreg::RegKey;

const USER_DATA: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData";
const PRODUCT_LIMIT: usize = 30;

#[derive(Clone, Debug, Default, Serialize)]
pub struct InstallerLinks {
    pub partial: bool,
    pub package_count: usize,
    /// Includes uniquely attributed packages outside the top products list.
    pub linked_count: usize,
    /// Packages with incompatible ownership evidence are excluded from products.
    pub conflict_count: usize,
    pub products: Vec<ProductLink>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProductLink {
    pub name: String,
    pub package_count: usize,
    pub logical_bytes: u64,
}

pub(super) fn inspect(progress: &ScanProgress) -> Result<InstallerLinks> {
    progress.check()?;
    let Ok(windows) = crate::system_tools::windows_dir() else {
        return Ok(InstallerLinks {
            partial: true,
            ..Default::default()
        });
    };
    inspect_at(&windows.join("Installer"), progress, read_registry)
}

fn inspect_at(
    directory: &Path,
    progress: &ScanProgress,
    read_links: impl FnOnce(&mut Packages, &ScanProgress) -> Result<()>,
) -> Result<InstallerLinks> {
    progress.check()?;
    let mut packages = Packages::default();
    packages.collect(directory, progress)?;
    progress.check()?;
    if !packages.files.is_empty() {
        read_links(&mut packages, progress)?;
    }
    packages.finish(progress)
}

#[derive(Default)]
struct Packages {
    partial: bool,
    paths: HashMap<String, FileIdentity>,
    files: HashMap<FileIdentity, (u64, Owner)>,
}

#[derive(Default)]
enum Owner {
    #[default]
    Unknown,
    Product {
        code: String,
        name: Option<String>,
    },
    Conflict,
}

impl Owner {
    fn claim(&mut self, code: &str, name: Option<&str>) {
        match self {
            Self::Unknown => {
                *self = Self::Product {
                    code: code.to_owned(),
                    name: name.map(str::to_owned),
                };
            }
            Self::Product {
                code: previous,
                name: label,
            } if previous.eq_ignore_ascii_case(code) => {
                if let Some(name) = name {
                    if label
                        .as_ref()
                        .is_some_and(|old| !old.eq_ignore_ascii_case(name))
                    {
                        *self = Self::Conflict;
                    } else {
                        *label = Some(name.to_owned());
                    }
                }
            }
            _ => *self = Self::Conflict,
        }
    }
}

fn skip(meta: &fs::Metadata) -> bool {
    meta.file_attributes()
        & (FILE_ATTRIBUTE_REPARSE_POINT
            | FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        != 0
}

fn package_file(path: &Path) -> io::Result<(FileIdentity, u64)> {
    let file = open_for_verification(
        path,
        false,
        0,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
    )?;
    let meta = file.metadata()?;
    if !meta.is_file() || skip(&meta) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok((FileIdentity::read(&file)?, meta.len()))
}

impl Packages {
    fn collect(&mut self, directory: &Path, progress: &ScanProgress) -> Result<()> {
        // Pin only while enumerating the top level. No registry path is opened.
        let Ok(_parents) = pin_directory(directory, false) else {
            self.partial = true;
            return Ok(());
        };
        if !directory
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_dir() && !skip(&meta))
        {
            self.partial = true;
            return Ok(());
        }
        let Ok(entries) = fs::read_dir(directory) else {
            self.partial = true;
            return Ok(());
        };
        for entry in entries {
            progress.check()?;
            let Ok(entry) = entry else {
                self.partial = true;
                continue;
            };
            let path = entry.path();
            if !path.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("msi") || ext.eq_ignore_ascii_case("msp")
            }) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                self.partial = true;
                continue;
            };
            if skip(&meta) {
                self.partial = true;
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let (Some(key), Ok((id, size))) = (path.to_str(), package_file(&path)) else {
                self.partial = true;
                continue;
            };
            let saved = self.files.entry(id).or_insert((size, Owner::Unknown));
            if saved.0 != size {
                self.partial = true;
                saved.1 = Owner::Conflict;
            }
            if let Some(other) = self
                .paths
                .insert(key.to_ascii_lowercase(), id)
                .filter(|old| *old != id)
            {
                self.partial = true;
                saved.1 = Owner::Conflict;
                self.files.get_mut(&other).unwrap().1 = Owner::Conflict;
            }
        }
        Ok(())
    }

    // Exact in-memory join against enumerated files. Never expand variables,
    // canonicalize a LocalPackage value, or accept a basename alone.
    fn lookup(&self, raw: &str, suffix: &str) -> Option<FileIdentity> {
        let key = raw.replace('/', "\\").to_ascii_lowercase();
        if !key.ends_with(suffix) {
            return None;
        }
        self.paths.get(&key).copied()
    }

    fn claim(&mut self, id: FileIdentity, code: &str, name: Option<&str>) {
        if let Some((_, owner)) = self.files.get_mut(&id) {
            owner.claim(code, name);
        }
    }

    fn patch(&mut self, ids: [Option<FileIdentity>; 3], code: &str, name: Option<&str>) {
        let mut matches = ids.into_iter().flatten();
        let Some(first) = matches.next() else {
            return;
        };
        if matches.all(|id| id == first) {
            self.claim(first, code, name);
        } else {
            // Contradictory paths for a single patch cannot establish ownership.
            for id in ids.into_iter().flatten() {
                if let Some((_, owner)) = self.files.get_mut(&id) {
                    *owner = Owner::Conflict;
                }
            }
        }
    }

    fn finish(self, progress: &ScanProgress) -> Result<InstallerLinks> {
        progress.check()?;
        let mut links = InstallerLinks {
            partial: self.partial,
            package_count: self.files.len(),
            ..Default::default()
        };
        let mut groups = HashMap::new();
        for (bytes, owner) in self.files.into_values() {
            progress.check()?;
            match owner {
                Owner::Product {
                    name: Some(name), ..
                } => {
                    links.linked_count += 1;
                    let product = groups.entry(name).or_insert((0usize, 0u64));
                    product.0 += 1;
                    product.1 = product.1.saturating_add(bytes);
                }
                Owner::Conflict => links.conflict_count += 1,
                _ => {}
            }
        }
        links.products = groups
            .into_iter()
            .map(|(name, (package_count, logical_bytes))| ProductLink {
                name,
                package_count,
                logical_bytes,
            })
            .collect();
        links.products.sort_unstable_by(|a, b| {
            b.logical_bytes
                .cmp(&a.logical_bytes)
                .then_with(|| a.name.cmp(&b.name))
        });
        links.products.truncate(PRODUCT_LIMIT);
        progress.check()?;
        Ok(links)
    }
}

fn valid_user(sid: &str) -> bool {
    let Some(rest) = sid.strip_prefix("S-1-") else {
        return false;
    };
    sid.len() <= 184
        && rest.contains('-')
        && rest
            .split('-')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

fn valid_code(key: &str) -> bool {
    key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

fn display_name(value: &str) -> Option<&str> {
    let name = value.trim();
    (!name.is_empty()
        && name.chars().count() <= 160
        && !name.contains(['\\', '/'])
        && !name.chars().any(char::is_control)
        && !name.to_ascii_uppercase().contains("S-1-")
        && !name.split(|c: char| !c.is_ascii_hexdigit()).any(valid_code))
    .then_some(name)
}

struct Registry<'a> {
    progress: &'a ScanProgress,
    partial: bool,
}

fn read_registry(packages: &mut Packages, progress: &ScanProgress) -> Result<()> {
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(users) = machine.open_subkey_with_flags(USER_DATA, KEY_READ | KEY_WOW64_64KEY) else {
        packages.partial = true;
        return Ok(());
    };
    let mut registry = Registry {
        progress,
        partial: false,
    };
    registry.each(&users, valid_user, |registry, _, user| {
        let Some(products) = registry.child(user, "Products") else {
            return Ok(());
        };
        let shared = registry.child(user, "Patches");
        registry.each(&products, valid_code, |registry, code, product| {
            registry.product(packages, code, product, shared.as_ref())
        })
    })?;
    packages.partial |= registry.partial;
    Ok(())
}

impl Registry<'_> {
    fn optional<T>(&mut self, result: io::Result<T>) -> Option<T> {
        match result {
            Ok(value) => Some(value),
            Err(error) => {
                self.partial |= error.kind() != io::ErrorKind::NotFound;
                None
            }
        }
    }

    fn child(&mut self, parent: &RegKey, name: &str) -> Option<RegKey> {
        self.optional(parent.open_subkey_with_flags(name, KEY_READ | KEY_WOW64_64KEY))
    }

    fn each(
        &mut self,
        parent: &RegKey,
        accept: fn(&str) -> bool,
        mut visit: impl FnMut(&mut Self, &str, &RegKey) -> Result<()>,
    ) -> Result<()> {
        for item in parent.enum_keys() {
            self.progress.check()?;
            let Ok(key) = item else {
                self.partial = true;
                break;
            };
            if !accept(&key) {
                continue;
            }
            let Some(child) = self.child(parent, &key) else {
                self.partial = true;
                continue;
            };
            visit(self, &key, &child)?;
        }
        Ok(())
    }

    fn local_package(
        &mut self,
        packages: &Packages,
        key: &RegKey,
        suffix: &str,
    ) -> Option<FileIdentity> {
        let raw: String = self.optional(key.get_value("LocalPackage"))?;
        packages.lookup(&raw, suffix)
    }

    fn product(
        &mut self,
        packages: &mut Packages,
        code: &str,
        product: &RegKey,
        shared: Option<&RegKey>,
    ) -> Result<()> {
        let properties = self.child(product, "InstallProperties");
        let title: Option<String> = properties
            .as_ref()
            .and_then(|key| self.optional(key.get_value("DisplayName")));
        let name = title.as_deref().and_then(display_name);
        if let Some(id) = properties
            .as_ref()
            .and_then(|key| self.local_package(packages, key, ".msi"))
        {
            packages.claim(id, code, name);
        }

        // A patch is attributed only when this product lists the patch code.
        // Some registrations store LocalPackage on the per-user patch instead.
        let Some(patches) = self.child(product, "Patches") else {
            return Ok(());
        };
        self.each(&patches, valid_code, |registry, patch_code, patch| {
            let common = shared.and_then(|parent| registry.child(parent, patch_code));
            let properties = common
                .as_ref()
                .and_then(|key| registry.child(key, "InstallProperties"));
            let ids = [Some(patch), common.as_ref(), properties.as_ref()]
                .map(|key| key.and_then(|key| registry.local_package(packages, key, ".msp")));
            packages.patch(ids, code, name);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests;
