use super::diskmap::label;
use dism_core::app_space::AppSpaceReport;
use dism_core::fmt_bytes;
use std::io::{self, Write};

fn size(bytes: Option<u64>) -> String {
    bytes.map(fmt_bytes).unwrap_or_else(|| "unknown".into())
}

fn partial(incomplete: bool) -> &'static str {
    if incomplete {
        " [partial]"
    } else {
        ""
    }
}

pub(super) fn write_report(mut out: impl Write, report: &AppSpaceReport) -> io::Result<()> {
    writeln!(
        out,
        "Measured NTFS allocation {} ({} shared){}",
        size(report.allocated_bytes),
        size(report.shared_bytes),
        partial(report.partial),
    )?;
    writeln!(
        out,
        "Unique files {}  |  Hard-link aliases excluded {}",
        report.file_count, report.hard_link_aliases
    )?;
    if report.apps.is_empty() {
        writeln!(out, "No supported apps found in the locations checked.")?;
    } else {
        // Keep the variable-width app label last, including CJK names.
        writeln!(
            out,
            "\n{:>12} {:>12} {:>12}  App",
            "Allocation", "Exclusive", "Shared"
        )?;
        for app in &report.apps {
            writeln!(
                out,
                "{:>12} {:>12} {:>12}  {}{}",
                size(app.allocated_bytes),
                size(app.exclusive_bytes),
                size(app.shared_bytes),
                label(&app.name),
                partial(app.partial),
            )?;
        }
        writeln!(
            out,
            "Shared files can appear under several apps. Only the overall total counts them once."
        )?;
        writeln!(out, "These sizes do not predict cleanup savings.")?;
        for app in &report.apps {
            if app.locations.is_empty() && app.rule_ids.is_empty() {
                continue;
            }
            writeln!(
                out,
                "\n{}  (exclusive allocation by location)",
                label(&app.name)
            )?;
            if app.cross_category_bytes.is_some_and(|bytes| bytes > 0) {
                writeln!(
                    out,
                    "  Across categories {} (included in exclusive)",
                    size(app.cross_category_bytes)
                )?;
            }
            for location in &app.locations {
                writeln!(
                    out,
                    "  {:<10} {:>12}  {}{}",
                    format!("{:?}", location.category),
                    size(location.allocated_bytes),
                    label(&location.path.to_string_lossy()),
                    partial(location.partial)
                )?;
            }
            if !app.rule_ids.is_empty() {
                writeln!(out, "  Related rules  {}", app.rule_ids.join(", "))?;
            }
        }
    }
    if report.partial {
        writeln!(out, "Some locations or measurements were unavailable.")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use dism_core::app_space::{AppSpaceApp, AppSpaceLocation, Category};

    #[test]
    fn renders_shared_usage_without_summing_overlapping_apps_and_marks_partial_results() {
        let report = AppSpaceReport {
            apps: ["A", "B"]
                .into_iter()
                .map(|name| AppSpaceApp {
                    id: name.to_lowercase(),
                    name: name.to_owned(),
                    allocated_bytes: Some(85),
                    exclusive_bytes: Some(15),
                    cross_category_bytes: Some(0),
                    shared_bytes: Some(70),
                    partial: true,
                    rule_ids: vec!["clean-001".into()],
                    locations: vec![AppSpaceLocation {
                        path: "C:\\App\nCache".into(),
                        category: Category::Cache,
                        allocated_bytes: None,
                        partial: true,
                    }],
                })
                .collect(),
            allocated_bytes: Some(100),
            shared_bytes: Some(70),
            file_count: 3,
            hard_link_aliases: 1,
            partial: true,
        };
        let mut output = Vec::new();
        write_report(&mut output, &report).unwrap();
        let text = String::from_utf8(output).unwrap();
        assert!(text.contains("100 B (70 B shared) [partial]"));
        assert!(!text.contains("170 B"));
        assert!(text.contains("unknown"));
        assert!(text.contains("exclusive allocation by location"));
        assert!(text.contains(r"C:\App\nCache [partial]"));
        assert!(text.contains("clean-001"));
    }
}
