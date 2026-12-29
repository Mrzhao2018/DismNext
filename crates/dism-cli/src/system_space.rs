use super::diskmap::label;
use dism_core::fmt_bytes;
use dism_core::system_space::SystemSpaceReport;
use std::io::{self, Write};

fn size(bytes: Option<u64>) -> String {
    bytes.map(fmt_bytes).unwrap_or_else(|| "unknown".into())
}

pub(super) fn write_report(mut out: impl Write, report: &SystemSpaceReport) -> io::Result<()> {
    let usage = &report.usage;
    writeln!(
        out,
        "Windows storage (read only)  {}{}",
        size(usage.allocated_bytes),
        if usage.partial { " [partial]" } else { "" }
    )?;
    writeln!(
        out,
        "Shared or uncertain {}  |  {} unique files  |  {} hard-link aliases excluded",
        size(usage.shared_bytes),
        usage.file_count,
        usage.hard_link_aliases
    )?;
    writeln!(
        out,
        "{:<20} {:>13} {:>13} {:>13}",
        "Area", "Exclusive", "Shared", "Related"
    )?;
    for area in &usage.areas {
        let name = match area.id.as_str() {
            "winsxs" => "WinSxS",
            "installer" => "Windows Installer",
            "assembly" => ".NET assemblies",
            "drivers" => "Driver repository",
            "downloads" => "NVIDIA downloads",
            other => other,
        };
        let note = if area.partial {
            " [partial]"
        } else if area.locations.is_empty() {
            " [not found]"
        } else {
            ""
        };
        writeln!(
            out,
            "{name:<20} {:>13} {:>13} {:>13}{note}",
            size(area.exclusive_bytes),
            size(area.shared_bytes),
            size(area.allocated_bytes)
        )?;
        if area.cross_category_bytes.is_some_and(|n| n > 0) {
            writeln!(
                out,
                "  Across categories {} (included in exclusive)",
                size(area.cross_category_bytes)
            )?;
        }
        for row in area.locations.iter().take(8) {
            writeln!(
                out,
                "  {:<17} {:>13}  {}{}",
                row.key,
                size(row.allocated_bytes),
                label(&row.path.to_string_lossy()),
                if row.partial { " [partial]" } else { "" }
            )?;
        }
        if area.locations.len() > 8 {
            writeln!(
                out,
                "  {} additional locations in --json",
                area.locations.len() - 8
            )?;
        }
    }
    let dism = &report.component;
    writeln!(out, "\nDISM /AnalyzeComponentStore  {:?}", dism.status)?;
    for (field, value) in [
        ("Actual size", &dism.actual_size),
        ("Shared with Windows (included)", &dism.shared_size),
        ("Backups and disabled features", &dism.backups_size),
        ("Cache and temporary data", &dism.cache_size),
        ("Last cleanup", &dism.last_cleanup),
    ] {
        if let Some(v) = value {
            writeln!(out, "  {field}  {}", label(v))?;
        }
    }
    if let Some(n) = dism.reclaimable_packages {
        writeln!(out, "  Reclaimable packages  {n}")?;
    }
    if let Some(yes) = dism.recommended {
        writeln!(
            out,
            "  Component cleanup recommended  {}",
            if yes { "yes" } else { "no" }
        )?;
    }
    let ins = &report.installer;
    writeln!(
        out,
        "\nInstaller associations  {} of {} linked, {} conflicting{}",
        ins.linked_count,
        ins.package_count,
        ins.conflict_count,
        if ins.partial { " [partial]" } else { "" }
    )?;
    for product in &ins.products {
        writeln!(
            out,
            "  {} packages  {} logical  {}",
            product.package_count,
            fmt_bytes(product.logical_bytes),
            label(&product.name)
        )?;
    }
    writeln!(
        out,
        "\nMatched third-party drivers  {}",
        report.drivers.len()
    )?;
    for d in &report.drivers {
        writeln!(
            out,
            "  {:?}  {}  {}  {}  {}",
            d.status,
            label(&d.published_name),
            label(&d.provider),
            label(&d.original_name),
            label(&d.version)
        )?;
    }
    writeln!(out, "\nShared files count once globally. DISM and Installer figures have separate scopes. Sizes do not predict cleanup savings.")
}
