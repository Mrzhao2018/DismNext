use dism_core::diskmap::{AllocatedView, DiskAllocation, DiskAnalysisReport, SkipKind};
use dism_core::fmt_bytes;
use std::io::{self, Write};

// Keep paths on one terminal line. JSON retains the original names.
pub(super) fn label(text: &str) -> String {
    let mut value = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_control() {
            value.extend(ch.escape_default());
        } else {
            value.push(ch);
        }
    }
    value
}

fn write_summary(
    mut out: impl Write,
    report: &DiskAnalysisReport,
) -> io::Result<Option<&AllocatedView>> {
    writeln!(
        out,
        "=== Disk Analysis: {} ({} ms) ===",
        label(&report.root_path),
        report.elapsed_ms
    )?;
    writeln!(
        out,
        "Logical size: {} | Files: {} | Dirs: {}",
        fmt_bytes(report.total_bytes),
        report.total_files,
        report.total_dirs
    )?;
    let view = match &report.allocation {
        Some(DiskAllocation::Measured {
            allocated_bytes,
            hard_link_aliases,
            unmeasured_files,
            unreadable_entries,
        }) => {
            let partial = if *unmeasured_files > 0 || *unreadable_entries > 0 {
                " (partial)"
            } else {
                ""
            };
            writeln!(out, "Measured NTFS file data: {}{partial} | Hard-link aliases excluded: {hard_link_aliases}", fmt_bytes(*allocated_bytes))?;
            writeln!(
                out,
                "Unmeasured files: {unmeasured_files} | Unreadable entries: {unreadable_entries}"
            )?;
            if report.allocated_view.is_none() {
                writeln!(
                    out,
                    "Allocation rankings unavailable. Showing logical sizes."
                )?;
            }
            report.allocated_view.as_ref()
        }
        Some(DiskAllocation::UnsupportedFileSystem) => {
            writeln!(
                out,
                "Allocation measurement requires NTFS. Showing logical sizes."
            )?;
            None
        }
        Some(DiskAllocation::Unavailable) => {
            writeln!(
                out,
                "Could not query the target volume. Showing logical sizes."
            )?;
            None
        }
        None => None,
    };

    if let Some(view) = view {
        if view.linked_files > 0 {
            writeln!(
                out,
                "Hard-linked files counted once: {} ({})",
                view.linked_files,
                fmt_bytes(view.linked_bytes)
            )?;
        }
        if let Some(usage) = &view.tree.usage {
            if usage.shared_files > 0 {
                writeln!(
                    out,
                    "Included in the total: {} files with links outside the observed set ({})",
                    usage.shared_files,
                    fmt_bytes(usage.shared_bytes)
                )?;
            }
            writeln!(
                out,
                "Sparse: {} | Compressed: {} | Skipped offline: {} | Skipped reparse points: {}",
                usage.sparse_files,
                usage.compressed_files,
                usage.offline_entries,
                usage.reparse_entries
            )?;
        }
        writeln!(
            out,
            "Allocation measures disk usage. Space freed by removal may differ."
        )?;
    }
    Ok(view)
}

pub(super) fn write_report(mut out: impl Write, report: &DiskAnalysisReport) -> io::Result<()> {
    let view = write_summary(&mut out, report)?;
    // Each view was ranked before truncation. Re-sorting the logical list
    // would miss files unique to the allocation ranking.
    let (tree, extensions, largest, basis) = if let Some(view) = view {
        (
            &view.tree,
            &view.extensions,
            &view.largest_files,
            "NTFS Allocation",
        )
    } else {
        (
            &report.tree,
            &report.extensions,
            &report.largest_files,
            "Logical Size",
        )
    };
    writeln!(out, "\nTop Subdirectories / Entries by {basis}:")?;
    for child in tree.children.iter().take(15) {
        let usage = child.usage.as_ref();
        let partial = usage.is_some_and(|u| u.unreadable_entries > 0 || u.unmeasured_files > 0);
        if partial && child.size_bytes == 0 {
            write!(out, "  {:>10} {:>8}", "unknown", "-")?;
        } else {
            let pct = 100.0 * child.size_bytes as f64 / tree.size_bytes.max(1) as f64;
            write!(out, "  {:>10} ({pct:5.1}%)", fmt_bytes(child.size_bytes))?;
        }
        let kind = if child.is_aggregate && child.ext.as_deref() == Some("(shared)") {
            "[SHARED]"
        } else if child.is_aggregate {
            "[OTHER]"
        } else if child.is_dir {
            "[DIR]"
        } else {
            "[FILE]"
        };
        write!(out, "  {kind:<8} {}", label(&child.name))?;
        if partial {
            write!(out, " (partial)")?;
        }
        if let Some(u) = usage.filter(|u| u.shared_files > 0) {
            write!(
                out,
                " ({} shared, counted above this directory)",
                fmt_bytes(u.shared_bytes)
            )?;
        }
        writeln!(out)?;
    }
    writeln!(out, "\nTop Extensions by {basis}:")?;
    for ext in extensions.iter().take(10) {
        let unit = if ext.file_count == 1 { "file" } else { "files" };
        writeln!(
            out,
            "  {:<12} {:>10} ({} {unit})",
            label(&ext.ext),
            fmt_bytes(ext.size_bytes),
            ext.file_count
        )?;
    }
    writeln!(out, "\nLargest Files by {basis}:")?;
    for file in largest.iter().take(10) {
        if view.is_some() {
            let amount = file
                .allocated_bytes
                .map(fmt_bytes)
                .unwrap_or_else(|| "unknown".into());
            write!(
                out,
                "  {amount:>10}  {} (logical {})",
                label(&file.path),
                fmt_bytes(file.size_bytes)
            )?;
            if let Some(links) = file.link_count.filter(|n| *n > 1) {
                write!(out, " [{links} links]")?;
            }
            if file.sparse {
                write!(out, " [sparse]")?;
            }
            if file.compressed {
                write!(out, " [compressed]")?;
            }
            writeln!(out)?;
        } else {
            writeln!(
                out,
                "  {:>10}  {}",
                fmt_bytes(file.size_bytes),
                label(&file.path)
            )?;
        }
    }
    if let Some(view) = view.filter(|v| !v.skipped_samples.is_empty()) {
        writeln!(out, "\nSkipped entries (sample):")?;
        for sample in view.skipped_samples.iter().take(5) {
            let reason = match sample.kind {
                SkipKind::Reparse => "reparse point",
                SkipKind::Offline => "offline",
                SkipKind::Unreadable => "unreadable",
                SkipKind::Unmeasured => "unmeasured",
            };
            writeln!(out, "  {reason:<14} {}", label(&sample.path))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use dism_core::diskmap::NodeUsage;
    use serde_json::json;

    fn render(report: &DiskAnalysisReport) -> String {
        let mut output = Vec::new();
        write_report(&mut output, report).unwrap();
        String::from_utf8(output).unwrap()
    }

    fn fixture() -> DiskAnalysisReport {
        let node = |name: &str, bytes: u64| {
            json!({
                "name": name, "path": name, "size_bytes": bytes, "is_dir": true,
                "is_aggregate": false, "is_cache_hint": false, "aggregate_count": 0,
                "file_count": 1, "dir_count": 0, "children": []
            })
        };
        let mut logical = node("root", 8192);
        logical["children"] = json!([node("logical-dir", 8192)]);
        let mut allocated = node("root", 4096);
        let mut shared = node("Shared hard links", 3072);
        shared["is_aggregate"] = json!(true);
        shared["ext"] = json!("(shared)");
        let mut unknown = node("unreadable-dir", 0);
        unknown["usage"] = json!(NodeUsage {
            unreadable_entries: 1,
            ..Default::default()
        });
        allocated["children"] = json!([shared, node("measured-dir", 1024), unknown]);
        serde_json::from_value(json!({
            "root_path": "root", "elapsed_ms": 1, "total_files": 3, "total_dirs": 2,
            "total_bytes": 8192, "tree": logical, "extensions": [],
            "largest_files": [{"name":"large","ext":".img","path":"large.img","size_bytes":8192}],
            "allocation": {"status":"measured","allocated_bytes":4096,"hard_link_aliases":1,
                           "unmeasured_files":0,"unreadable_entries":1},
            "allocated_view": {
                "tree": allocated, "linked_bytes":3072, "linked_files":1,
                "extensions":[{"ext":".bin","size_bytes":3072,"file_count":1,"color":"",
                               "description":{"zh":"","en":""}}],
                "largest_files":[{"name":"data","ext":".bin","path":"数据.bin","size_bytes":5120,
                                  "allocated_bytes":3072,"link_count":2,"compressed":true}],
                "skipped_samples":[{"path":"test\npath","kind":"offline"}]
            }
        }))
        .unwrap()
    }

    #[test]
    fn measured_rankings_have_their_own_entries_and_denominator() {
        let report = fixture();
        let text = render(&report);
        assert!(text.contains("4.0 KB (partial)"));
        assert!(text
            .lines()
            .any(|l| l.contains("25.0%") && l.contains("measured-dir")));
        assert!(text.contains("[SHARED] Shared hard links"));
        assert!(text
            .lines()
            .any(|l| l.contains("unknown") && l.contains("unreadable-dir")));
        assert!(text
            .lines()
            .any(|l| l.contains(".bin") && l.contains("3.0 KB (1 file)")));
        assert!(text.contains("3.0 KB  数据.bin (logical 5.0 KB) [2 links] [compressed]"));
        assert!(text.contains(r"test\npath"));
        assert!(!text.contains("logical-dir") && !text.contains("large.img"));
        let json = serde_json::to_value(report).unwrap();
        assert_eq!(json["largest_files"][0]["path"], "large.img");
        assert_eq!(
            json["allocated_view"]["largest_files"][0]["allocated_bytes"],
            3072
        );
    }

    #[test]
    fn missing_allocation_support_keeps_logical_rankings() {
        let mut report = fixture();
        report.allocated_view = None;
        for status in [
            None,
            Some(DiskAllocation::UnsupportedFileSystem),
            Some(DiskAllocation::Unavailable),
        ] {
            report.allocation = status;
            let text = render(&report);
            assert_eq!(
                text.contains("Showing logical sizes."),
                report.allocation.is_some()
            );
            assert!(text.contains("logical-dir") && text.contains("8.0 KB  large.img"));
            assert!(!text.contains("by NTFS Allocation"));
        }
    }
}
