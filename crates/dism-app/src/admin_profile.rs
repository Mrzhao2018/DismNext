use super::{check_directory, known_folder, wide_path};
use anyhow::{ensure, Context, Result};
use std::ffi::CStr;
use std::fs::{self, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr::null_mut;
use std::time::Duration;
use windows::Win32::UI::Shell::FOLDERID_ProgramData;
use windows_sys::Win32::Foundation::{LocalFree, HANDLE};
use windows_sys::Win32::Security::{
    Authorization::ConvertSidToStringSidA, GetTokenInformation, TokenSessionId, TokenUser,
    TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateDirectoryW, GetVolumeInformationByHandleW, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

#[derive(PartialEq, Eq)]
struct Identity {
    sid: String,
    session: u32,
}

impl Identity {
    fn current() -> Result<Self> {
        let mut handle = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
        let token = unsafe { OwnedHandle::from_raw_handle(handle) };
        Self::read(token.as_raw_handle())
    }

    fn read(token: HANDLE) -> Result<Self> {
        // TOKEN_USER points into this aligned buffer, which also holds its SID.
        let mut user = [0usize; 32];
        let mut session = 0u32;
        let mut required = 0;
        let mut text = null_mut();
        unsafe {
            if GetTokenInformation(
                token,
                TokenUser,
                user.as_mut_ptr().cast(),
                size_of_val(&user) as u32,
                &mut required,
            ) == 0
                || GetTokenInformation(
                    token,
                    TokenSessionId,
                    (&mut session as *mut u32).cast(),
                    size_of::<u32>() as u32,
                    &mut required,
                ) == 0
                || ConvertSidToStringSidA((*user.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text)
                    == 0
            {
                return Err(io::Error::last_os_error().into());
            }
            // ConvertSidToStringSidA emits an ASCII SDDL SID, never an account name.
            let sid = CStr::from_ptr(text.cast()).to_string_lossy().into_owned();
            LocalFree(text.cast());
            Ok(Self { sid, session })
        }
    }
}

pub(crate) fn verify_browser_identity(token: HANDLE) -> Result<()> {
    ensure!(
        Identity::read(token)? == Identity::current()?,
        "WebView2 must run under the same Windows user and session as DismNext"
    );
    Ok(())
}

fn profile_acls(sid: &str) -> (String, String) {
    // The elevated and filtered tokens can have the same user SID. Keep ownership
    // with Administrators so the filtered token has no implicit WRITE_DAC.
    let base = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
    let container = format!("{base}(A;;FRFX;;;{sid})S:(ML;;NW;;;HI)");
    // User data root: read/traverse and add files/subdirectories, no DELETE,
    // DELETE_CHILD, WRITE_ATTRIBUTES, WRITE_DAC or WRITE_OWNER. Only descendants
    // inherit Modify. WebView2 creates its own EBWebView tree at medium integrity.
    let data = format!("{base}(A;;0x1200af;;;{sid})(A;OICIIO;0x1301bf;;;{sid})S:(ML;OICI;NW;;;ME)");
    (container, data)
}

fn create_new(path: &Path, acl: &str) -> io::Result<()> {
    let wide = wide_path(path);
    crate::desktop_security::with_security(acl, |security| {
        if unsafe { CreateDirectoryW(wide.as_ptr(), security) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })
}

fn check_parent(path: &Path) -> Result<()> {
    ensure!(
        matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))),
        "The WebView2 profile requires local ProgramData"
    );
    check_directory(path)?;
    let directory = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut flags = 0;
    if unsafe {
        GetVolumeInformationByHandleW(
            directory.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            &mut flags,
            null_mut(),
            0,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    const FILE_PERSISTENT_ACLS: u32 = 8;
    ensure!(
        flags & FILE_PERSISTENT_ACLS != 0,
        "ProgramData must support persistent Windows file permissions"
    );
    Ok(())
}

pub(crate) struct AdminProfile {
    container: PathBuf,
    data: PathBuf,
}

impl AdminProfile {
    pub(crate) fn new() -> Result<Self> {
        let parent = known_folder(&FOLDERID_ProgramData)?;
        check_parent(&parent)?;
        let (container_acl, data_acl) = profile_acls(&Identity::current()?.sid);
        let nonce = crate::request_security::new_session_token()?;
        let container = parent.join(format!("DismNext-WebView2-{nonce}"));
        create_new(&container, &container_acl)
            .context("Could not create the isolated WebView2 directory")?;
        let data = container.join("Profile");
        if let Err(error) = create_new(&data, &data_acl) {
            // Never recurse into an existing directory on a creation failure.
            let _ = fs::remove_dir(&container);
            return Err(error).context("Could not create the WebView2 user data directory");
        }
        let profile = Self { container, data };
        check_directory(profile.path())?;
        Ok(profile)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.data
    }
}

impl Drop for AdminProfile {
    fn drop(&mut self) {
        // The browser may still hold files briefly after its controller closes.
        // Rust's Windows remove_dir_all opens children relative to directory
        // handles without following reparse points. Never walk names manually.
        for delay in [0, 50, 100, 200, 400, 800] {
            std::thread::sleep(Duration::from_millis(delay));
            if check_directory(self.path()).is_err() {
                return;
            }
            if fs::remove_dir_all(self.path()).is_ok() {
                let _ = fs::remove_dir(&self.container);
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_descriptors_parse_and_only_grant_user_modify_below_root() {
        let identity = Identity::current().unwrap();
        let (container, data) = profile_acls(&identity.sid);
        for acl in [&container, &data] {
            crate::desktop_security::with_security(acl, |_| Ok(())).unwrap();
            assert!(acl.starts_with("O:BAD:P"));
            assert!(!acl.contains(";;;WD)") && !acl.contains(";;;BU)"));
        }
        assert!(container.contains(&format!("(A;;FRFX;;;{})", identity.sid)));
        assert!(data.contains(&format!("(A;OICIIO;0x1301bf;;;{})", identity.sid)));
        assert!(data.ends_with("S:(ML;OICI;NW;;;ME)"));
    }

    #[test]
    fn browser_identity_requires_a_queryable_token() {
        let mut handle = null_mut();
        assert_ne!(
            unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) },
            0
        );
        let token = unsafe { OwnedHandle::from_raw_handle(handle) };
        verify_browser_identity(token.as_raw_handle()).unwrap();
        assert!(verify_browser_identity(null_mut()).is_err());
    }
}
