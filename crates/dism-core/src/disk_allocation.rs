use crate::duplicate_recycle::FileIdentity;
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::mem::{size_of, MaybeUninit};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::ptr::null_mut;
use windows_sys::Win32::Storage::FileSystem::{
    FileCompressionInfo, FileStandardInfo, GetFileInformationByHandleEx,
    GetVolumeInformationByHandleW, FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_SPARSE_FILE,
    FILE_COMPRESSION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
/// Allocation of ordinary files' default data streams within the scan root.
pub enum DiskAllocation {
    Measured {
        allocated_bytes: u64,
        hard_link_aliases: usize,
        unmeasured_files: usize,
        unreadable_entries: usize,
    },
    UnsupportedFileSystem,
    Unavailable,
}

pub(crate) struct AllocationScan;

pub(crate) struct FileAllocation {
    pub(crate) bytes: u64,
    pub(crate) link_count: u32,
    /// Only multi-link files need an identity for deduplication.
    pub(crate) linked: Option<FileIdentity>,
}

impl AllocationScan {
    pub(crate) fn require_ntfs(path: &Path) -> Result<(), DiskAllocation> {
        let file = open_for_attributes(path, FILE_FLAG_BACKUP_SEMANTICS)
            .map_err(|_| DiskAllocation::Unavailable)?;
        let mut fs_name = [0u16; 32];
        let ok = unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                fs_name.as_mut_ptr(),
                fs_name.len() as u32,
            )
        };
        if ok == 0 {
            return Err(DiskAllocation::Unavailable);
        }
        if !String::from_utf16_lossy(&fs_name)
            .trim_end_matches('\0')
            .eq_ignore_ascii_case("NTFS")
        {
            return Err(DiskAllocation::UnsupportedFileSystem);
        }
        Ok(())
    }

    // A single handle query can feed both per-component and global totals.
    pub(crate) fn measure_file(
        path: &Path,
        attributes: u32,
    ) -> Option<(u64, Option<FileIdentity>)> {
        let allocation = Self::measure_file_with_links(path, attributes)?;
        Some((allocation.bytes, allocation.linked))
    }

    pub(crate) fn measure_file_with_links(path: &Path, attributes: u32) -> Option<FileAllocation> {
        let file = open_for_attributes(path, 0).ok()?;
        let mut standard = MaybeUninit::<FILE_STANDARD_INFO>::uninit();
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileStandardInfo,
                standard.as_mut_ptr().cast(),
                size_of::<FILE_STANDARD_INFO>() as u32,
            )
        };
        if ok == 0 {
            return None;
        }
        let standard = unsafe { standard.assume_init() };
        if standard.Directory != 0 || standard.DeletePending != 0 || standard.NumberOfLinks == 0 {
            return None;
        }

        let bytes = if attributes & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_SPARSE_FILE) != 0 {
            compressed_allocation(&file)?
        } else {
            standard.AllocationSize.try_into().ok()?
        };

        let linked = if standard.NumberOfLinks > 1 {
            Some(FileIdentity::read(&file).ok()?)
        } else {
            None
        };
        Some(FileAllocation {
            bytes,
            link_count: standard.NumberOfLinks,
            linked,
        })
    }
}

fn open_for_attributes(path: &Path, extra_flags: u32) -> std::io::Result<File> {
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | extra_flags)
        .open(path)
}

fn compressed_allocation(file: &File) -> Option<u64> {
    let mut info = MaybeUninit::<FILE_COMPRESSION_INFO>::uninit();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileCompressionInfo,
            info.as_mut_ptr().cast(),
            size_of::<FILE_COMPRESSION_INFO>() as u32,
        )
    };
    if ok == 0 {
        return None;
    }
    unsafe { info.assume_init() }
        .CompressedFileSize
        .try_into()
        .ok()
}
