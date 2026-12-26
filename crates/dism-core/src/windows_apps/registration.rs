//! Query deployment records independently of the registry-backed app picker.
use crate::appx::{classify_appx, AppxCategory};
use crate::scan_progress::ScanProgress;
use crate::win_util::CREATE_NO_WINDOW;
use anyhow::{anyhow, ensure, Context, Result};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Registrations {
    pub current_user_checked: bool,
    pub all_users_checked: bool,
    pub packages: Vec<Registration>,
}

#[derive(Default, Deserialize)]
pub(super) struct Registration {
    pub full_name: String,
    pub install_location: String,
    pub current_user: Option<bool>,
    pub other_users: Option<bool>,
    pub staged: Option<bool>,
    pub framework: bool,
    pub non_removable: bool,
    #[serde(skip)]
    pub dependents: Vec<String>,
}

impl Registration {
    pub(super) fn permits_removal(&self) -> bool {
        let parts: Vec<_> = self.full_name.split('_').collect();
        let [name, version, arch, "", publisher] = parts.as_slice() else {
            return false; // Includes resource packages and bundles.
        };
        [name, version, arch, publisher]
            .iter()
            .all(|s| !s.is_empty())
            && !self.install_location.is_empty()
            && self.current_user == Some(true)
            && !self.framework
            && !self.non_removable
            && self.staged != Some(true)
            && self.dependents.is_empty()
            && !matches!(
                classify_appx(name, &self.install_location),
                AppxCategory::Framework | AppxCategory::SystemCore
            )
    }
}

// The script has no caller-supplied arguments. Keep SIDs inside this process.
// PowerShell hashtables merge full names case-insensitively, never by family.
const QUERY: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$types = 'Main','Framework','Optional','Resource','Bundle'
$mine = $all = $null
try { $mine = @(Get-AppxPackage -PackageTypeFilter $types) } catch { $mine = $null }
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    try { $all = @(Get-AppxPackage -AllUsers -PackageTypeFilter $types) } catch { $all = $null }
}
$current = @{}
$packages = @{}
foreach ($p in $mine) {
    $current[$p.PackageFullName] = $true
    $packages[$p.PackageFullName] = $p
}
foreach ($p in $all) { $packages[$p.PackageFullName] = $p }
$rows = @(foreach ($p in $packages.Values) {
    $isCurrent = $null
    if ($null -ne $mine) { $isCurrent = $current.ContainsKey($p.PackageFullName) }
    $other = $staged = $null
    if ($null -ne $all -and $p.PackageUserInformation) {
        $other = $staged = $false
        foreach ($user in $p.PackageUserInformation) {
            $sid = $user.UserSecurityId.Sid
            if ($user.InstallState -eq 'Staged') { $staged = $true }
            elseif ($user.InstallState -eq 'Installed' -and $sid) {
                if ($sid -ne $identity.User.Value) { $other = $true }
            } else {
                if (!$other) { $other = $null }
                if (!$staged) { $staged = $null }
            }
        }
    }
    if ($p.IsPartiallyStaged) { $staged = $true }
    $deps = $p.Dependencies
    if ($null -eq $deps) { throw 'Package dependencies unavailable' }
    @{
        full_name = $p.PackageFullName
        install_location = [string]$p.InstallLocation
        current_user = $isCurrent
        other_users = $other
        staged = $staged
        framework = $p.IsFramework
        non_removable = ($p.NonRemovable -ne $false -or [string]$p.Status -ne 'Ok' -or $p.IsDevelopmentMode)
        dependencies = @(foreach ($d in $deps) { $d.PackageFullName })
    }
})
$result = @{ current_user_checked = $null -ne $mine; all_users_checked = $null -ne $all; packages = $rows }
[Console]::Write((ConvertTo-Json -InputObject $result -Depth 4 -Compress))
"#;

fn decode(bytes: &[u8]) -> Result<Registrations> {
    #[derive(Deserialize)]
    struct Record {
        #[serde(flatten)]
        package: Registration,
        dependencies: Vec<String>,
    }
    #[derive(Deserialize)]
    struct Snapshot {
        current_user_checked: bool,
        all_users_checked: bool,
        packages: Vec<Record>,
    }
    let snapshot: Snapshot = serde_json::from_slice(bytes).context("Incomplete AppX query")?;
    // Build the reverse graph before any caller filters by location or type.
    let mut users: HashMap<String, Vec<String>> = HashMap::new();
    let mut packages = Vec::with_capacity(snapshot.packages.len());
    for record in snapshot.packages {
        let package = record.package;
        ensure!(!package.full_name.is_empty(), "Missing AppX package name");
        for dependency in record.dependencies {
            ensure!(!dependency.is_empty(), "Missing AppX dependency name");
            users
                .entry(dependency.to_ascii_lowercase())
                .or_default()
                .push(package.full_name.clone());
        }
        packages.push(package);
    }
    for p in &mut packages {
        if let Some(mut names) = users.remove(&p.full_name.to_ascii_lowercase()) {
            names.sort_unstable();
            names.dedup();
            p.dependents = names;
        }
    }
    Ok(Registrations {
        current_user_checked: snapshot.current_user_checked,
        all_users_checked: snapshot.all_users_checked,
        packages,
    })
}

pub(super) fn query(progress: &ScanProgress) -> Result<Registrations> {
    progress.check()?;
    let mut child = crate::system_tools::powershell_command()?
        .args(["-NoProfile", "-NonInteractive", "-Command", QUERY])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .context("Could not launch AppX query")?;
    let result = (|| {
        // Drain while polling. An ordinary inventory exceeds the pipe buffer.
        const LIMIT: u64 = 32 * 1024 * 1024;
        let stdout = child.stdout.take().context("Missing AppX query output")?;
        let reader = thread::Builder::new().spawn(move || {
            let mut output = Vec::new();
            stdout.take(LIMIT + 1).read_to_end(&mut output)?;
            Ok::<_, std::io::Error>(output)
        })?;
        let start = Instant::now();
        loop {
            progress.check()?;
            if let Some(exit) = child.try_wait()? {
                ensure!(exit.success(), "AppX registration query failed");
                break;
            }
            ensure!(
                start.elapsed() < Duration::from_secs(60),
                "AppX query timed out"
            );
            thread::sleep(Duration::from_millis(75));
        }
        let bytes = reader
            .join()
            .map_err(|_| anyhow!("AppX query read failed"))??;
        ensure!(bytes.len() as u64 <= LIMIT, "AppX query output too large");
        progress.check()?;
        decode(&bytes)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn verify(registrations: &Registrations, full_name: &str) -> Result<()> {
    ensure!(
        registrations.current_user_checked,
        "Could not verify current AppX registrations"
    );
    let mut matches = registrations
        .packages
        .iter()
        .filter(|p| p.full_name.eq_ignore_ascii_case(full_name));
    let package = matches
        .next()
        .context("AppX registration changed. Refresh the app list.")?;
    ensure!(
        matches.next().is_none() && package.permits_removal(),
        "AppX package is protected, referenced, staged or not registered for this user"
    );
    Ok(())
}

pub(crate) fn ensure_removable(full_name: &str) -> Result<()> {
    verify(&query(&ScanProgress::default())?, full_name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const ID: &str = "Demo_1.0.0.0_x64__publisher";

    fn record(id: &str) -> Value {
        json!({
            "full_name": id, "install_location": format!(r"C:\Program Files\WindowsApps\{id}"),
            "current_user": true, "other_users": null, "staged": null,
            "framework": false, "non_removable": false, "dependencies": []
        })
    }

    fn sample(packages: Vec<Value>) -> Result<Registrations> {
        decode(&serde_json::to_vec(&json!({
            "current_user_checked": true, "all_users_checked": false, "packages": packages
        }))?)
    }

    #[test]
    fn dependency_checks_use_exact_full_names_even_across_install_roots() {
        let newer = "Demo_2.0.0.0_x64__publisher";
        let source = "Client_1.0.0.0_x64__another";
        let mut client = record(source);
        client["install_location"] = json!(r"C:\Windows\SystemApps\Client");
        client["dependencies"] = json!([ID.to_ascii_lowercase(), ID]);
        let data = sample(vec![record(ID), record(newer), client]).unwrap();
        assert_eq!(data.packages[0].dependents, [source]);
        assert_eq!(data.packages[1].other_users, None);
        assert_eq!(data.packages[1].staged, None);
        assert!(verify(&data, ID).is_err());
        assert!(verify(&data, source).is_err());
        assert!(verify(&data, &newer.to_ascii_uppercase()).is_ok());
        assert!(verify(&data, "Demo_2.0.0.0_x86__publisher").is_err());
        assert!(verify(&data, "Demo_2.0.0.0_x64__other").is_err());
        assert!(verify(&data, "Demo_3.0.0.0_x64__publisher").is_err());
    }

    #[test]
    fn verification_rejects_unknown_protected_and_unregistered_packages() {
        for (field, value) in [
            ("current_user", Value::Null),
            ("current_user", json!(false)),
            ("framework", json!(true)),
            ("non_removable", json!(true)),
            ("staged", json!(true)),
            ("install_location", json!("")),
        ] {
            let mut row = record(ID);
            row[field] = value;
            assert!(verify(&sample(vec![row]).unwrap(), ID).is_err(), "{field}");
        }
        for id in [
            "Microsoft.WindowsStore_1.0.0.0_x64__publisher",
            "Demo_1.0.0.0_neutral_split.language-zh-hans_publisher",
            "Demo_1.0.0.0_neutral_~_publisher",
        ] {
            assert!(verify(&sample(vec![record(id)]).unwrap(), id).is_err());
        }
        let mut broken = record(ID);
        broken["dependencies"] = Value::Null;
        assert!(sample(vec![broken]).is_err());
        let mut unchecked = sample(vec![record(ID)]).unwrap();
        unchecked.current_user_checked = false;
        assert!(verify(&unchecked, ID).is_err());
    }

    #[test]
    fn cancelled_query_does_not_start_powershell() {
        let progress = ScanProgress::default();
        progress.cancel();
        assert!(query(&progress)
            .err()
            .unwrap()
            .is::<crate::scan_progress::ScanCancelled>());
    }
}
