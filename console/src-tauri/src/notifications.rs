use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRequest {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationResult {
    pub shown: bool,
    pub fallback: bool,
    pub reason: String,
}

pub fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn sanitize_text(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\n')
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn notification_result(title: &str, body: &str, spawned: Result<bool, String>) -> NotificationResult {
    if title.trim().is_empty() || body.trim().is_empty() {
        return NotificationResult {
            shown: false,
            fallback: true,
            reason: "notification_empty: 标题或正文为空，保留应用内事件".into(),
        };
    }
    match spawned {
        Ok(true) => NotificationResult {
            shown: true,
            fallback: false,
            reason: "windows_toast: 已提交 Windows 本地通知".into(),
        },
        Ok(false) => NotificationResult {
            shown: false,
            fallback: true,
            reason: "toast_not_available: 系统通知不可用，保留应用内事件".into(),
        },
        Err(error) => NotificationResult {
            shown: false,
            fallback: true,
            reason: format!("toast_spawn_failed: {error}"),
        },
    }
}

pub fn build_toast_script(title: &str, body: &str) -> String {
    let title = escape_xml(&sanitize_text(title, 80));
    let body = escape_xml(&sanitize_text(body, 180));
    format!(
        r#"$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$xmlText = '<toast><visual><binding template="ToastText02"><text id="1">{title}</text><text id="2">{body}</text></binding></visual></toast>'
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlText)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('QuietSentry Console').Show($toast)
"#
    )
}

fn show_toast(title: &str, body: &str) -> Result<bool, String> {
    let script = build_toast_script(title, body);
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(true)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("exit {}", output.status)
        } else {
            stderr
        })
    }
}

#[tauri::command]
pub fn send_windows_notification(request: NotificationRequest) -> NotificationResult {
    let title = sanitize_text(&request.title, 80);
    let body = sanitize_text(&request.body, 180);
    let result = show_toast(&title, &body);
    notification_result(&title, &body, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_toast_xml() {
        assert_eq!(escape_xml("<b>A&B'\"</b>"), "&lt;b&gt;A&amp;B&apos;&quot;&lt;/b&gt;");
    }

    #[test]
    fn empty_notification_falls_back() {
        let result = notification_result(" ", "  ", Ok(true));
        assert!(!result.shown);
        assert!(result.fallback);
        assert!(result.reason.starts_with("notification_empty"));
    }

    #[test]
    fn successful_toast_is_reported() {
        let result = notification_result("有人靠近", "后院设备 · 14:31", Ok(true));
        assert!(result.shown);
        assert!(!result.fallback);
    }

    #[test]
    fn unavailable_toast_falls_back() {
        let result = notification_result("有人靠近", "后院设备 · 14:31", Ok(false));
        assert!(!result.shown);
        assert!(result.fallback);
        assert!(result.reason.starts_with("toast_not_available"));
    }

    #[test]
    fn script_contains_sanitized_text_and_has_no_raw_quotes() {
        let script = build_toast_script("a'b", "<c>");
        assert!(script.contains("a&apos;b"));
        assert!(script.contains("&lt;c&gt;"));
        assert!(script.contains("<toast>"));
        assert!(!script.contains("a'b"));
    }
}
