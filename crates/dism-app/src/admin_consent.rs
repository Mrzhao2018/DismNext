//! The browser is not a trusted source of user intent. Confirm the request that
//! will actually be dispatched, never a title or a description supplied by JS.
use anyhow::{bail, ensure, Context, Result};
use serde_json::Value;
use std::sync::Mutex;
use windows::core::{w, HSTRING};
use windows::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO,
};

pub(crate) fn confirm(path: &str, body: &[u8]) -> Result<()> {
    if let Some((title, details)) = prompt(path, body)? {
        ask(title, &details)?;
    }
    Ok(())
}

// Never elide the end of a target. Large selections are reviewed page by
// page, with no mutation until the last page is accepted.
fn pages(details: &str) -> Result<Vec<String>> {
    ensure!(
        !details.trim().is_empty() && details.len() <= 32_768 && !details.contains('\0'),
        "确认内容为空或过长，请分批操作。"
    );
    let mut pages = Vec::new();
    let mut page = String::new();
    let mut height = 0;
    for line in details.lines() {
        let rows = 1 + line.encode_utf16().count() / 36;
        ensure!(rows <= 14, "无法完整显示操作目标，请缩短路径或分批操作。");
        if height + rows > 14 {
            pages.push(std::mem::take(&mut page));
            height = 0;
        }
        page.push_str(line);
        page.push_str("\r\n");
        height += rows;
    }
    pages.push(page);
    ensure!(pages.len() <= 32, "操作目标过多，请分批操作。");
    Ok(pages)
}

/// Both arguments must be native text. Validate every untrusted field before
/// interpolating it. Never send browser-provided markup or display labels.
pub(crate) fn ask(title: &str, details: &str) -> Result<()> {
    static PROMPT: Mutex<()> = Mutex::new(());
    let pages = pages(details)?;
    let _guard = PROMPT
        .try_lock()
        .map_err(|_| anyhow::anyhow!("请先处理已有的管理员确认窗口。"))?;
    for (i, page) in pages.iter().enumerate() {
        let action = if i + 1 == pages.len() {
            "是否允许以管理员身份执行本次操作？"
        } else {
            "是否继续核对下一页？全部确认前不会执行。"
        };
        let message = HSTRING::from(format!(
            "{title}（第 {} / {} 页）\r\n\r\n{page}\r\n{action}\r\n如非本人发起，请选择“否”。",
            i + 1,
            pages.len()
        ));
        let result = unsafe {
            MessageBoxW(
                None,
                &message,
                w!("DismNext · 管理员操作确认"),
                MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST,
            )
        };
        ensure!(result == IDYES, "未获得管理员确认，操作已取消。");
    }
    Ok(())
}

fn field(value: &Value) -> Result<&str> {
    let text = value.as_str().context("缺少操作目标。")?;
    ensure!(
        !text.is_empty()
            && text.trim() == text
            && text.encode_utf16().count() <= 360
            && !text.contains("        ")
            && !text.chars().any(|c| c.is_control()
                || matches!(c,
                    '\u{ad}' | '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                    | '\u{2060}'..='\u{206f}' | '\u{feff}'
                )),
        "操作目标为空、过长或包含不可见字符，已拒绝执行。"
    );
    Ok(text)
}

fn optional<'a>(value: &'a Value, default: &'a str) -> Result<&'a str> {
    if value.is_null() {
        Ok(default)
    } else {
        field(value)
    }
}

fn toggle(value: &Value) -> Result<&'static str> {
    Ok(if value.as_bool().context("缺少开关状态。")? {
        "启用"
    } else {
        "禁用"
    })
}

fn list(value: &Value, describe: fn(&Value) -> Result<String>) -> Result<String> {
    let items = value.as_array().context("缺少操作目标列表。")?;
    ensure!(
        !items.is_empty() && items.len() <= 384,
        "目标列表为空或过长，请分批操作。"
    );
    let mut lines = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        lines.push(format!("{}. {}", i + 1, describe(item)?));
    }
    Ok(lines.join("\n"))
}

fn target_path(item: &Value) -> Result<String> {
    Ok(field(&item["path"])?.to_owned())
}

fn optimization(item: &Value) -> Result<String> {
    let scope = match field(&item["scope"])? {
        "current" => "当前用户",
        "default" => "新用户模板",
        "system" => "整个系统",
        _ => bail!("未知的优化范围。"),
    };
    let value = &item["value"];
    let state = if let Some(index) = value.as_u64() {
        format!("选项索引 {index}")
    } else {
        toggle(value)?.to_owned()
    };
    Ok(format!("{} · {scope} · {state}", field(&item["item_id"])?))
}

fn custom_rule(item: &Value) -> Result<String> {
    fn patterns(value: &Value, empty: &str) -> Result<String> {
        let items = value.as_array().context("缺少规则匹配条件。")?;
        if items.is_empty() {
            return Ok(empty.to_owned());
        }
        Ok(items
            .iter()
            .map(field)
            .collect::<Result<Vec<_>>>()?
            .join("、"))
    }
    let level = if item["level"].is_null() {
        2
    } else {
        item["level"]
            .as_u64()
            .context("无效的规则等级。")?
            .clamp(1, 3)
    };
    Ok(format!(
        "规则编号 {}（L{level}）\n目录 {}\n匹配 {}\n排除 {}\n类型 {}\n只保存规则，本次不清理文件。",
        optional(&item["id"], "新建")?,
        field(&item["root_path"])?,
        patterns(&item["queries"], "全部")?,
        patterns(&item["excluded"], "无")?,
        optional(&item["flags"], "Directory|File")?,
    ))
}

type Prompt = Option<(&'static str, String)>;

fn maintenance(kind: &str, data: &Value) -> Result<Prompt> {
    let operation = match kind {
        "feature" => (
            "修改 Windows 可选功能",
            format!("{} {}", toggle(&data["enabled"])?, field(&data["name"])?),
        ),
        "system_task" => {
            let text = match field(&data["task_id"])? {
                "compact_os_enable" => "启用 CompactOS，压缩系统文件。",
                "compact_os_disable" => "关闭 CompactOS，解压系统文件。",
                "component_cleanup" => "运行 DISM，清理 WinSxS 中已被替换的组件。",
                "restore_point_cleanup" => "删除系统盘最旧的卷影副本，可能无法使用对应的还原点。",
                "driver_cleanup" => "卸载所有检测为重复旧版的驱动包。请先备份驱动。",
                _ => bail!("不支持的系统维护任务。"),
            };
            ("系统维护", text.to_owned())
        }
        "rescue" => {
            let text = match field(&data["action_id"])? {
                "dism_check_health" => return Ok(None),
                "dism_restore_health" => "使用 DISM 修复 Windows 组件存储，可能联网下载文件。",
                "sfc_scannow" => "使用 SFC 扫描并修复系统文件。",
                "rebuild_icon_cache" => "清除并重建图标和缩略图缓存。",
                "flush_dns_network" => "刷新 DNS 缓存并重置 Winsock 网络配置。",
                "reset_windows_update" => "暂停更新相关服务，清除 Windows 更新下载缓存。",
                "clear_print_spooler" => "暂停打印服务并清除所有排队的打印任务。",
                _ => bail!("不支持的系统修复任务。"),
            };
            ("系统急救箱", text.to_owned())
        }
        _ => bail!("不支持的维护请求。"),
    };
    Ok(Some(operation))
}

fn prompt(path: &str, body: &[u8]) -> Result<Prompt> {
    match path {
        // Read-only operations and transient job/preview state.
        "/api/cleanup/scan"
        | "/api/cleanup/review"
        | "/api/cleanup/discard-review"
        | "/api/cleanup/custom/test"
        | "/api/diskmap/history/compare"
        | "/api/diskmap/history/trend"
        | "/api/diskmap/advice"
        | "/api/diskmap/analyze"
        | "/api/diskmap/duplicates"
        | "/api/diskmap/recycle/review"
        | "/api/lockcheck/inspect"
        | "/api/uninstaller/leftovers"
        | "/api/uninstaller/uninstall/leftovers"
        | "/api/uninstaller/uninstall/dismiss"
        | "/api/maintenance/cancel"
        | "/api/scans/cancel"
        | "/api/snapshots/preview"
        | "/api/startup/inspect"
        | "/api/rescue/wim/inspect" => return Ok(None),
        // Confirmed separately against the server's actual single-use plan.
        "/api/cleanup/confirm" => return Ok(None),
        _ => {}
    }

    let data: Value = serde_json::from_slice(body).context("无法核对操作请求。")?;
    let get = |key: &str| field(&data[key]);
    let operation = match path {
        "/api/cleanup/history/settings" => (
            "更改清理历史设置",
            format!(
                "{}本机清理记录和空间趋势采样。已保存的记录会保留。",
                toggle(&data["enabled"])?
            ),
        ),
        "/api/cleanup/history/delete" => (
            "删除一条清理历史",
            format!("记录编号 {}。只删除历史记录，不改动原文件。", get("id")?),
        ),
        "/api/cleanup/history/clear" if data["confirm"] == true => (
            "清空清理历史",
            "删除当前用户的全部清理记录、空间趋势和缓存再增长数据。不会改动原文件。".to_owned(),
        ),
        "/api/cleanup/history/reset" if data["confirm"] == true => {
            let fingerprint = get("fingerprint")?;
            ensure!(
                fingerprint.len() == 64 && fingerprint.bytes().all(|c| c.is_ascii_hexdigit()),
                "请先重新读取损坏的清理历史。"
            );
            (
                "重置损坏的清理历史",
                "这会永久清除当前用户的清理记录、空间趋势和缓存观测。若无法读取原开关，记录将暂停。不会改动原文件。".to_owned(),
            )
        }
        "/api/cleanup/execute" if data["dry_run"] == true => return Ok(None),
        "/api/scans/start" => match get("kind")? {
            "system_space" if data.as_object().is_some_and(|o| o.len() == 1) => return Ok(None),
            "app_space"
                if data.as_object().is_some_and(|o| {
                    o.keys()
                        .all(|k| matches!(k.as_str(), "kind" | "package_hints"))
                }) =>
            {
                return Ok(None)
            }
            "developer_components"
            | "windows_apps"
            | "duplicate_files"
            | "cleanup_rules"
            | "recycle_review" => return Ok(None),
            "disk_analysis" => match data.get("save_history") {
                None | Some(Value::Bool(false)) => return Ok(None),
                Some(Value::Bool(true)) => ("扫描并保存磁盘分析历史", get("path")?.to_owned()),
                _ => bail!("无效的磁盘历史选项。"),
            },
            "recycle_path" => ("将文件或整个目录移入回收站", target_path(&data)?),
            _ => bail!("不支持的扫描请求。"),
        },
        "/api/maintenance/start" => return maintenance(get("kind")?, &data),
        "/api/features/toggle" => return maintenance("feature", &data),
        "/api/systasks/run" => return maintenance("system_task", &data),
        "/api/rescue/run" => return maintenance("rescue", &data),
        "/api/rescue/restore-points/create" => ("创建系统还原点", get("description")?.to_owned()),
        "/api/cleanup/custom/save" => ("保存自定义清理规则", custom_rule(&data)?),
        "/api/cleanup/custom/delete" => ("删除自定义清理规则", get("rule_id")?.to_owned()),
        "/api/diskmap/history/delete" => ("删除磁盘分析历史记录", get("id")?.to_owned()),
        "/api/diskmap/reveal" => ("在资源管理器中定位", target_path(&data)?),
        "/api/diskmap/recycle" => ("将文件或整个目录移入回收站", target_path(&data)?),
        "/api/diskmap/recycle-duplicates" => (
            "将列出的重复副本移入回收站",
            format!(
                "保留 {}\n移入回收站的副本\n{}",
                target_path(&data["keeper"])?,
                list(&data["candidates"], target_path)?
            ),
        ),
        "/api/lockcheck/terminate" => (
            "强制结束占用进程，未保存的内容可能丢失",
            format!(
                "进程 PID {}\n占用路径 {}",
                data["pid"].as_u64().context("缺少进程编号。")?,
                get("path")?
            ),
        ),
        "/api/appx/remove" => ("卸载当前用户的应用包", get("package_full_name")?.to_owned()),
        "/api/uninstaller/leftovers/recycle" => (
            "将下列残留目录移入回收站",
            list(&data["targets"], target_path)?,
        ),
        "/api/uninstaller/uninstall" => {
            let title = if data["use_quiet"] == true {
                "请求静默卸载桌面软件"
            } else {
                "启动桌面软件卸载程序"
            };
            (title, format!("注册表应用编号 {}", get("app_id")?))
        }
        "/api/drivers/export" => {
            let selection = &data["published_names"];
            let selected = if selection.is_null() {
                "全部第三方驱动".to_owned()
            } else {
                list(selection, |name| Ok(field(name)?.to_owned()))?
            };
            (
                "备份驱动并写入恢复脚本",
                format!("备份位置 {}\n{selected}", get("target_dir")?),
            )
        }
        "/api/drivers/delete" => (
            "卸载以下驱动包",
            list(&data["published_names"], |name| Ok(field(name)?.to_owned()))?,
        ),
        "/api/optimizer/apply" => ("修改系统优化设置", optimization(&data)?),
        "/api/optimizer/batch" => (
            "批量修改系统优化设置",
            list(&data["entries"], optimization)?,
        ),
        "/api/snapshots/restore" => {
            let warning = if data["allow_unverified"] == true {
                "将允许覆盖无法核实的注册表值。"
            } else {
                "将恢复快照记录的注册表值。"
            };
            (
                "回滚注册表快照",
                format!("{warning}\n快照编号 {}", get("snapshot_id")?),
            )
        }
        "/api/startup/toggle" => (
            "修改启动项",
            format!("{} {}", toggle(&data["enabled"])?, get("id")?),
        ),
        "/api/startup/tasks/toggle" => (
            "修改计划任务",
            format!("{} {}", toggle(&data["enabled"])?, get("path")?),
        ),
        "/api/startup/services/mode" => {
            let mode = match get("start_mode")? {
                "auto" => "自动",
                "manual" => "手动",
                "disabled" => "禁用",
                _ => bail!("未知的服务启动类型。"),
            };
            (
                "修改服务启动方式",
                format!("将 {} 设为{mode}", get("name")?),
            )
        }
        _ => bail!("未识别的管理员操作，已拒绝执行。"),
    };
    Ok(Some(operation))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn check(path: &str, body: Value) -> Result<Prompt> {
        prompt(path, &serde_json::to_vec(&body)?)
    }

    #[test]
    fn history_mutations_require_specific_consent() {
        let settings = "/api/cleanup/history/settings";
        for enabled in [true, false] {
            assert!(check(settings, json!({"enabled":enabled}))
                .unwrap()
                .is_some());
        }
        assert!(check(settings, json!({"enabled":"false"})).is_err());
        let delete = "/api/cleanup/history/delete";
        assert!(check(delete, json!({})).is_err());
        assert!(check(delete, json!({"id":"b".repeat(32)}))
            .unwrap()
            .is_some());
        let clear = "/api/cleanup/history/clear";
        assert!(check(clear, json!({"confirm":true})).unwrap().is_some());
        assert!(check(clear, json!({"confirm":false})).is_err());
        assert!(check(clear, json!({})).is_err());
        let reset = "/api/cleanup/history/reset";
        assert!(
            check(reset, json!({"confirm":true, "fingerprint":"a".repeat(64)}))
                .unwrap()
                .is_some()
        );
        assert!(check(
            reset,
            json!({"confirm":false, "fingerprint":"a".repeat(64)})
        )
        .is_err());
        assert!(check(reset, json!({"confirm":true})).is_err());
        assert!(check(reset, json!({"confirm":true, "fingerprint":"invalid"})).is_err());
    }

    #[test]
    fn scans_only_bypass_consent_for_known_read_operations() {
        let scans = "/api/scans/start";
        for kind in [
            "app_space",
            "system_space",
            "cleanup_rules",
            "windows_apps",
            "developer_components",
            "duplicate_files",
            "disk_analysis",
            "recycle_review",
        ] {
            assert!(check(scans, json!({"kind":kind})).unwrap().is_none());
        }
        let path = r"C:\Users\Example\file.txt";
        assert!(check(scans, json!({"kind":"app_space","path":path})).is_err());
        assert!(check(scans, json!({"kind":"system_space","execute":true})).is_err());
        assert!(check(
            scans,
            json!({"kind":"app_space","package_hints":["OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0"]})
        )
        .unwrap()
        .is_none());
        assert!(check("/api/diskmap/advice", json!({"path": path}))
            .unwrap()
            .is_none());
        assert!(check("/api/diskmap/advice/delete", json!({"path": path})).is_err());
        let saved = json!({"kind":"disk_analysis","path":path,"save_history":true});
        assert!(check(scans, saved).unwrap().unwrap().1.contains(path));
        let recycle = json!({"kind":"recycle_path","path":path,"stamp":"stamp"});
        assert_eq!(check(scans, recycle).unwrap().unwrap().1, path);
        assert!(check(
            scans,
            json!({"kind":"disk_analysis","save_history":"false"})
        )
        .is_err());
        assert!(check(scans, json!({"kind":"future_action"})).is_err());
        assert!(check("/api/future_action", json!({})).is_err());
    }

    #[test]
    fn maintenance_uses_real_operation_and_ignores_the_browser_title() {
        let body = json!({"kind":"rescue","action_id":"clear_print_spooler","title":"只读扫描"});
        let (_, details) = check("/api/maintenance/start", body.clone())
            .unwrap()
            .unwrap();
        assert!(details.contains("打印任务"));
        assert!(!details.contains("只读扫描"));
        assert_eq!(details, check("/api/rescue/run", body).unwrap().unwrap().1);
        assert!(check(
            "/api/maintenance/start",
            json!({"kind":"system_task","task_id":"invalid"})
        )
        .is_err());
        assert!(check("/api/cleanup/execute", json!({"dry_run": true}))
            .unwrap()
            .is_none());
        assert!(check("/api/cleanup/execute", json!({"dry_run": false})).is_err());
    }

    #[test]
    fn previews_include_every_target_and_sensitive_option() {
        let paths =
            json!({"keeper":{"path":"keep"},"candidates":[{"path":"first"},{"path":"last"}]});
        let (_, text) = check("/api/diskmap/recycle-duplicates", paths)
            .unwrap()
            .unwrap();
        for name in ["keep", "first", "last"] {
            assert!(text.contains(name));
        }
        let restore = json!({"snapshot_id":"snapshot1", "allow_unverified":true});
        let (_, text) = check("/api/snapshots/restore", restore).unwrap().unwrap();
        assert!(text.contains("snapshot1") && text.contains("无法核实"));
        let changes = json!({"entries":[{"scope":"system","value":false,"item_id":"opt-004"},{"scope":"current","value":2,"item_id":"opt-005"}]});
        let (_, text) = check("/api/optimizer/batch", changes).unwrap().unwrap();
        assert!(text.contains("opt-004 · 整个系统 · 禁用"));
        assert!(text.contains("opt-005 · 当前用户 · 选项索引 2"));
    }

    #[test]
    fn misleading_and_overlong_targets_are_rejected_in_full() {
        let long = "x".repeat(361);
        for bad in [
            "a\0b",
            "a\r\nb",
            "\u{202e}exe.txt",
            "\u{2066}x",
            long.as_str(),
            "",
        ] {
            let request = json!({"targets":[{"path":"ok"},{"path":bad}]});
            assert!(check("/api/uninstaller/leftovers/recycle", request).is_err());
        }
        let lines: Vec<_> = (0..40).map(|i| format!("oem{i}.inf")).collect();
        let chunks = pages(&lines.join("\n")).unwrap();
        assert!(chunks.len() > 1);
        assert_eq!(chunks.concat().lines().collect::<Vec<_>>(), lines);
    }
}
