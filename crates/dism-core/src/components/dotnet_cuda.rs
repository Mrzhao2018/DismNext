//! Discover only version directories below known install roots. An uninstall
//! record can identify a component, but its InstallLocation is never traversed.
use super::{numeric_version, real_dir, real_file, Candidate, Kind};
use crate::uninstaller::Win32AppInfo;
use std::path::{Path, PathBuf};

const DOTNET: [(Kind, &str); 4] = [
    (Kind::DotnetSdk, "sdk"),
    (Kind::DotnetRuntime, r"shared\Microsoft.NETCore.App"),
    (Kind::DesktopRuntime, r"shared\Microsoft.WindowsDesktop.App"),
    (Kind::AspnetRuntime, r"shared\Microsoft.AspNetCore.App"),
];

fn numeric(version: &str, parts: usize) -> bool {
    version.split('.').count() == parts && numeric_version(version).is_some()
}

fn dotnet_version(version: &str) -> bool {
    let Some((base, suffix)) = version.split_once('-') else {
        return numeric(version, 3);
    };
    // Keep preview and RC identities separate from the final release.
    numeric(base, 3)
        && suffix.split_once('.').is_some_and(|(stage, build)| {
            matches!(stage, "preview" | "rc") && (1..=3).any(|parts| numeric(build, parts))
        })
}

fn candidate<'a>(
    out: &'a mut Vec<Candidate>,
    kind: Kind,
    version: &str,
    arch: &str,
) -> &'a mut Candidate {
    let index = out
        .iter()
        .position(|c| c.kind == kind && c.version == version && c.arch == arch)
        .unwrap_or_else(|| {
            out.push(Candidate {
                kind,
                version: version.into(),
                arch: arch.into(),
                paths: Vec::new(),
                app_ids: Vec::new(),
                managed_by_vs: false,
            });
            out.len() - 1
        });
    &mut out[index]
}

fn directory_version(kind: Kind, name: &str) -> Option<&str> {
    match kind {
        Kind::Cuda | Kind::Cudnn => name.strip_prefix(['v', 'V']).filter(|v| numeric(v, 2)),
        _ => dotnet_version(name).then_some(name),
    }
}

fn directories(root: &Path, kind: Kind, arch: &str, out: &mut Vec<Candidate>) {
    if !real_dir(root) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(version) = directory_version(kind, name) else {
            continue;
        };
        let path = entry.path();
        // Empty version directories can survive an upgrade. Do not use them
        // to suggest that another usable runtime or toolkit exists.
        let recognized = match kind {
            Kind::DotnetSdk => real_file(&path.join("dotnet.dll")),
            Kind::DotnetRuntime => real_file(&path.join("Microsoft.NETCore.App.deps.json")),
            Kind::DesktopRuntime => real_file(&path.join("Microsoft.WindowsDesktop.App.deps.json")),
            Kind::AspnetRuntime => real_file(&path.join("Microsoft.AspNetCore.App.deps.json")),
            Kind::Cuda => [r"bin\nvcc.exe", "version.json", r"include\cuda.h"]
                .iter()
                .any(|p| real_file(&path.join(p))),
            Kind::Cudnn => {
                real_dir(&path.join("bin"))
                    && (real_dir(&path.join("lib")) || real_dir(&path.join("include")))
            }
            _ => false,
        };
        if recognized {
            let row = candidate(out, kind, version, arch);
            if !row.paths.contains(&path) {
                row.paths.push(path);
            }
        }
    }
}

// SDK DisplayVersion is a bundle build (e.g. 9.3.2126.52810 for SDK
// 9.0.321). The uninstall registry view can also be x86 for an x64 runtime.
// Use the complete product title for both the version and the architecture.
fn dotnet_title(title: &str) -> Option<(Kind, &str, &str, bool)> {
    let vs_title = title.strip_suffix(" from visual studio");
    let (product, arch) = vs_title
        .unwrap_or(title)
        .strip_suffix(')')?
        .rsplit_once(" (")?;
    if !matches!(arch, "x86" | "x64" | "arm64") {
        return None;
    }
    let (kind, version) = if let Some(v) = product
        .strip_prefix("microsoft .net sdk ")
        .or_else(|| product.strip_prefix("microsoft .net core sdk "))
    {
        (Kind::DotnetSdk, v)
    } else if let Some(v) = product
        .strip_prefix("microsoft .net runtime - ")
        .or_else(|| product.strip_prefix("microsoft .net core runtime - "))
    {
        (Kind::DotnetRuntime, v)
    } else if let Some(v) = product.strip_prefix("microsoft windows desktop runtime - ") {
        (Kind::DesktopRuntime, v)
    } else {
        let v = product
            .strip_prefix("microsoft asp.net core ")?
            .strip_suffix(" - shared framework")?;
        (Kind::AspnetRuntime, v)
    };
    dotnet_version(version).then_some((kind, version, arch, vs_title.is_some()))
}

fn nvidia_title<'a>(title: &'a str, display_version: &'a str) -> Option<(Kind, &'a str)> {
    let (kind, version) = if let Some(v) = title.strip_prefix("nvidia cuda toolkit ") {
        (Kind::Cuda, v)
    } else if let Some(v) = title.strip_prefix("nvidia cudnn ") {
        (Kind::Cudnn, v)
    } else if matches!(title, "cudnn runtime" | "nvidia cudnn" | "cudnn") {
        (Kind::Cudnn, display_version)
    } else {
        return None;
    };
    (numeric(version, 2) && (display_version.is_empty() || display_version == version))
        .then_some((kind, version))
}

fn registrations(apps: &[Win32AppInfo], out: &mut Vec<Candidate>) {
    let mut support = Vec::new();
    for app in apps {
        let title = app.display_name.to_ascii_lowercase();
        let row = if app.publisher.eq_ignore_ascii_case("Microsoft Corporation") {
            let Some((kind, version, arch, vs)) = dotnet_title(&title) else {
                continue;
            };
            let row = candidate(out, kind, version, arch);
            if vs {
                row.managed_by_vs = true;
                row.app_ids.clear();
            }
            row
        } else if app.publisher.eq_ignore_ascii_case("NVIDIA Corporation") {
            if matches!(title.as_str(), "cudnn development" | "cudnn samples") {
                support.push(app);
                continue;
            }
            let Some((kind, version)) = nvidia_title(&title, &app.display_version) else {
                continue;
            };
            // CUDA and cuDNN package names do not encode a target architecture.
            candidate(out, kind, version, "")
        } else {
            continue;
        };
        if !row.managed_by_vs && !row.app_ids.contains(&app.id) {
            row.app_ids.push(app.id.clone());
        }
    }

    // Multiple CUDA variants of the runtime, development files and samples
    // share one cuDNN tree. A samples package alone is not a runtime.
    for app in support {
        if let Some(row) = out
            .iter_mut()
            .find(|c| c.kind == Kind::Cudnn && c.version == app.display_version)
        {
            if !row.app_ids.contains(&app.id) {
                row.app_ids.push(app.id.clone());
            }
        }
    }
}

fn dotnet(root: &Path, arch: &str, out: &mut Vec<Candidate>) {
    for (kind, folder) in DOTNET {
        directories(&root.join(folder), kind, arch, out);
    }
}

pub(super) fn discover(apps: &[Win32AppInfo], out: &mut Vec<Candidate>) {
    let native = std::env::var_os("ProgramW6432")
        .or_else(|| std::env::var_os("ProgramFiles"))
        .map(PathBuf::from);
    let x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);
    if let Some(root) = &native {
        let processor = std::env::var("PROCESSOR_ARCHITEW6432")
            .or_else(|_| std::env::var("PROCESSOR_ARCHITECTURE"))
            .unwrap_or_default();
        let arch = match processor.to_ascii_lowercase().as_str() {
            "arm64" => "arm64",
            "x86" if x86.is_none() => "x86",
            _ => "x64",
        };
        let net = root.join("dotnet");
        dotnet(&net, arch, out);
        if arch == "arm64" {
            dotnet(&net.join("x64"), "x64", out);
        }
        directories(
            &root.join(r"NVIDIA GPU Computing Toolkit\CUDA"),
            Kind::Cuda,
            "",
            out,
        );
        directories(&root.join(r"NVIDIA\CUDNN"), Kind::Cudnn, "", out);
    }
    if let Some(root) = x86.filter(|p| Some(p) != native.as_ref()) {
        dotnet(&root.join("dotnet"), "x86", out);
    }
    registrations(apps, out);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn microsoft(name: &str, version: &str) -> Win32AppInfo {
        Win32AppInfo {
            id: name.into(),
            key_name: String::new(),
            display_name: name.into(),
            publisher: "Microsoft Corporation".into(),
            display_version: version.into(),
            install_date: String::new(),
            install_location: String::new(),
            uninstall_string: String::new(),
            quiet_uninstall_string: String::new(),
            estimated_size_bytes: 0,
            scope: "system_x86".into(),
            is_msi: false,
        }
    }

    fn nvidia(name: &str, version: &str) -> Win32AppInfo {
        let mut app = microsoft(name, version);
        app.publisher = "NVIDIA Corporation".into();
        app.install_location = r"D:\untrusted\not-a-scan-root".into();
        app
    }

    #[test]
    fn matches_only_the_named_framework_version_and_architecture() {
        let mut rows = Vec::new();
        for (kind, version, arch) in [
            (Kind::DesktopRuntime, "6.0.36", "x64"),
            (Kind::DesktopRuntime, "6.0.36", "x86"),
            (Kind::DesktopRuntime, "6.0.3", "x64"),
            (Kind::DotnetRuntime, "6.0.36", "x64"),
        ] {
            candidate(&mut rows, kind, version, arch);
        }
        let desktop = microsoft(
            "Microsoft Windows Desktop Runtime - 6.0.36 (x64)",
            "6.0.36.34217",
        );
        let asp = microsoft(
            "Microsoft ASP.NET Core 5.0.8 - Shared Framework (x64)",
            "5.0.8.21318",
        );
        let runtime = microsoft("Microsoft .NET Runtime - 8.0.12 (arm64)", "8.0.12.12345");
        let wrong = nvidia("Microsoft .NET Runtime - 6.0.36 (x64)", "6.0.36");
        registrations(&[desktop.clone(), wrong, asp, runtime], &mut rows);
        assert_eq!(rows.len(), 6);
        assert_eq!(rows[0].app_ids, [desktop.id]);
        assert!(rows[1..4].iter().all(|c| c.app_ids.is_empty()));
        assert_eq!(rows[4].kind, Kind::AspnetRuntime);
        assert_eq!(rows[5].arch, "arm64");
    }

    #[test]
    fn abandoned_sdk_directories_are_not_versions() {
        let root = std::env::temp_dir().join(format!("dn-sdk-marker-{}", std::process::id()));
        std::fs::create_dir_all(root.join("9.0.100")).unwrap();
        std::fs::create_dir_all(root.join("10.0.100")).unwrap();
        std::fs::write(root.join("9.0.100/dotnet.dll"), b"fixture").unwrap();
        let mut rows = Vec::new();
        directories(&root, Kind::DotnetSdk, "x64", &mut rows);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].version, "9.0.100");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn visual_studio_ownership_wins_in_either_order() {
        let sdk = microsoft("Microsoft .NET SDK 9.0.321 (x64)", "9.3.2126.52810");
        let vs = microsoft(
            "Microsoft .NET SDK 9.0.321 (x64) from Visual Studio",
            "9.3.2126.52810",
        );
        for apps in [[sdk.clone(), vs.clone()], [vs, sdk]] {
            let mut rows = Vec::new();
            registrations(&apps, &mut rows);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].version, "9.0.321");
            assert!(rows[0].managed_by_vs && rows[0].app_ids.is_empty());
        }
    }

    #[test]
    fn rejects_ambiguous_titles_and_directory_suffixes() {
        for title in [
            "microsoft .net sdk 8.0.100",
            "microsoft .net sdk 8.0.100 (x64) tools",
            "microsoft .net runtime - 8.0 (x64)",
            "microsoft .net runtime - 8.0.1 (arm)",
            "microsoft asp.net core 8.0.1 - hosting bundle (x64)",
        ] {
            assert!(dotnet_title(title).is_none(), "{title}");
        }
        let preview = "10.0.100-preview.1.25120.13";
        assert_eq!(directory_version(Kind::DotnetSdk, preview), Some(preview));
        assert_eq!(
            directory_version(Kind::DotnetRuntime, "8.0.34"),
            Some("8.0.34")
        );
        assert_eq!(directory_version(Kind::Cuda, "v12.8"), Some("12.8"));
        assert_eq!(directory_version(Kind::Cudnn, "v9.7"), Some("9.7"));
        for folder in [
            "10.0.100-backup",
            "10.0.100.1",
            "v9.7_cuda11",
            "v9",
            "v9.7.0",
            "tools",
        ] {
            assert!(directory_version(Kind::Cuda, folder).is_none(), "{folder}");
            assert!(
                directory_version(Kind::DotnetSdk, folder).is_none(),
                "{folder}"
            );
        }
    }

    #[test]
    fn toolkit_registration_without_a_directory_does_not_collect_subcomponents() {
        let apps = [
            nvidia("NVIDIA CUDA Toolkit 12.8", "12.8"),
            nvidia("NVIDIA CUDA Toolkit 12.9", "12.8"),
            nvidia("NVIDIA CUDA Runtime 12.8", "12.8"),
            nvidia("NVIDIA Graphics Driver 617.14", "617.14"),
            nvidia("CUDNN Samples", "9.6"),
            microsoft("NVIDIA CUDA Toolkit 12.7", "12.7"),
        ];
        let mut rows = Vec::new();
        registrations(&apps, &mut rows);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, Kind::Cuda);
        assert_eq!(rows[0].version, "12.8");
        assert!(rows[0].paths.is_empty());
        assert_eq!(rows[0].app_ids, [apps[0].id.clone()]);
    }

    #[test]
    fn cudnn_support_packages_share_the_runtime_directory() {
        let mut rows = Vec::new();
        let path = PathBuf::from(r"C:\Program Files\NVIDIA\CUDNN\v9.7");
        candidate(&mut rows, Kind::Cudnn, "9.7", "")
            .paths
            .push(path.clone());
        let apps = [
            nvidia("CUDNN Development", "9.7"),
            nvidia("CUDNN Runtime", "9.7"),
            nvidia("CUDNN Samples", "9.7"),
            nvidia("CUDNN Runtime", "9.7"),
        ];
        registrations(&apps, &mut rows);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].paths, [path]);
        assert_eq!(rows[0].app_ids.len(), 3);
    }
}
