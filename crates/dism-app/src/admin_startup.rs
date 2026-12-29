//! Only fixed guidance and numeric OS codes may leave the administrator host.
//! WebView2 errors can include the profile path, a request URL or a credential.
use std::fmt;
use std::io;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;
use windows::core::{w, HSTRING};
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND};

pub(crate) const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub(crate) enum Stage {
    Wake,
    Listener(u16),
    Runtime,
    Profile,
    Environment,
    BrowserIdentity,
    RequestProtection,
    Window,
}

impl fmt::Display for Stage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Wake => "无法启动或唤回桌面窗口。请等待已有任务完成，完全退出旧版 DismNext 后再试。",
            Self::Listener(port) => return write!(f,
                "无法在 127.0.0.1:{port} 启动本地服务。请等待旧版退出，或用 --port 指定其他可用端口。"),
            Self::Runtime => "未找到可用的系统级 Microsoft Edge WebView2 Runtime。请安装或修复适用于所有用户的运行时，再重新打开 DismNext。",
            Self::Profile => "无法创建或验证 ProgramData 下的 WebView2 临时数据目录。请检查系统盘可用空间和目录访问策略。请勿修改 Program Files 或 ProgramData 的权限。",
            Self::Environment => "WebView2 初始化失败。请检查系统盘可用空间、ProgramData 访问策略及系统级 WebView2 Runtime 是否正常。",
            Self::BrowserIdentity => "无法验证 WebView2 进程的来源、账户、会话或权限。请在同一 Windows 账户和登录会话中重新启动，并检查系统级 WebView2 Runtime。",
            Self::RequestProtection => "无法启用管理员窗口的请求保护。请更新系统级 Microsoft Edge WebView2 Runtime 后重试。",
            Self::Window => "无法打开管理员窗口。请完全退出旧版 DismNext，检查系统级 WebView2 Runtime 后重试。",
        })
    }
}

fn diagnostic(error: &anyhow::Error) -> Option<String> {
    let stage = error.downcast_ref::<Stage>()?;
    if matches!(error.downcast_ref(), Some(RecvTimeoutError::Timeout)) {
        return Some(format!(
            "管理员窗口在 {} 秒内未能启动。请等待旧版完全退出后重试。若持续超时，请修复系统级 WebView2 Runtime。",
            STARTUP_TIMEOUT.as_secs()
        ));
    }
    let mut message = stage.to_string();
    let hresult = match error.downcast_ref::<webview2_com::Error>() {
        Some(webview2_com::Error::WindowsError(e)) => Some(e.code()),
        _ => error
            .downcast_ref::<windows::core::Error>()
            .map(|e| e.code()),
    };
    if let Some(code) = hresult {
        message.push_str(&format!("\r\n\r\nHRESULT 0x{:08X}", code.0));
    } else if let Some(code) = error
        .downcast_ref::<io::Error>()
        .and_then(io::Error::raw_os_error)
    {
        message.push_str(&format!("\r\n\r\nWin32 {code}"));
    }
    Some(message)
}

pub(crate) fn report(error: anyhow::Error, admin_window: bool) -> anyhow::Error {
    if !admin_window {
        return error;
    }
    let Some(message) = diagnostic(&error) else {
        return error;
    };
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(message.as_str()),
            w!("DismNext · 管理员窗口启动失败"),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
    // The Rust entry point also writes returned errors and their causes to stderr.
    anyhow::Error::msg(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_only_include_the_stage_and_numeric_codes() {
        let error = anyhow::Error::new(io::Error::from_raw_os_error(5))
            .context(r"C:\ProgramData\DismNext-WebView2-private-path\Profile")
            .context(Stage::Profile);
        let message = diagnostic(&error).unwrap();
        assert!(message.contains("ProgramData") && message.contains("请勿修改"));
        assert!(message.ends_with("Win32 5"));
        assert!(!message.contains("private-path"));

        let error = webview2_com::Error::WindowsError(windows::core::Error::from_hresult(
            windows::Win32::Foundation::E_NOINTERFACE,
        ));
        let error = anyhow::Error::new(error)
            .context("http://127.0.0.1:9527/#token=secret")
            .context(Stage::RequestProtection);
        let message = diagnostic(&error).unwrap();
        assert!(message.contains("请求保护"));
        assert!(message.ends_with("HRESULT 0x80004002"));
        assert!(!message.contains("secret") && !message.contains("127.0.0.1"));
    }

    #[test]
    fn timeout_is_distinct_from_an_aborted_window_start() {
        let timeout = anyhow::Error::new(RecvTimeoutError::Timeout).context(Stage::Window);
        let stopped = anyhow::Error::new(RecvTimeoutError::Disconnected).context(Stage::Window);
        assert!(diagnostic(&timeout).unwrap().contains("超时"));
        assert_eq!(diagnostic(&stopped).unwrap(), Stage::Window.to_string());
    }

    #[test]
    fn headless_and_unrelated_failures_stay_in_the_console() {
        let bind =
            anyhow::Error::new(io::Error::from_raw_os_error(10048)).context(Stage::Listener(9527));
        assert!(diagnostic(&bind).unwrap().contains("127.0.0.1:9527"));
        assert!(report(bind, false).is::<io::Error>());
        assert!(diagnostic(&anyhow::anyhow!("not a window failure")).is_none());
    }
}
