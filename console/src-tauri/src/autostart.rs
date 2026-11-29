use serde::Serialize;
use std::process::Command;

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE_NAME: &str = "QuietSentryConsole";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub enabled: bool,
    pub supported: bool,
    pub reason: String,
    pub command: Option<String>,
}

pub fn build_enable_args(exe: &str) -> Vec<String> {
    vec![
        "add".into(),
        RUN_KEY.into(),
        "/v".into(),
        VALUE_NAME.into(),
        "/t".into(),
        "REG_SZ".into(),
        "/d".into(),
        format!("\"{exe}\""),
        "/f".into(),
    ]
}

pub fn parse_query_output(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with(VALUE_NAME) {
            continue;
        }
        if let Some((_, value)) = trimmed.split_once("REG_SZ") {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
        if let Some(rest) = trimmed.strip_prefix(VALUE_NAME) {
            let value = rest.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn query_registry() -> Result<Option<String>, String> {
    let output = Command::new("reg")
        .args(["query", RUN_KEY, "/v", VALUE_NAME])
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(parse_query_output(&String::from_utf8_lossy(&output.stdout)))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn autostart_status() -> AutostartStatus {
    match query_registry() {
        Ok(Some(command)) => AutostartStatus {
            enabled: true,
            supported: true,
            reason: "registry_run: 已注册当前用户登录启动".into(),
            command: Some(command),
        },
        Ok(None) => AutostartStatus {
            enabled: false,
            supported: true,
            reason: "registry_absent: 当前用户登录启动未注册".into(),
            command: None,
        },
        Err(error) => AutostartStatus {
            enabled: false,
            supported: false,
            reason: format!("registry_error: {error}"),
            command: None,
        },
    }
}

fn current_exe() -> Result<String, String> {
    std::env::current_exe()
        .map(|path| path.to_string_lossy().to_string())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_autostart(enabled: bool) -> Result<AutostartStatus, String> {
    if enabled {
        let exe = current_exe()?;
        let output = Command::new("reg")
            .args(build_enable_args(&exe))
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(format!(
                "registry_write_failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
    } else {
        let output = Command::new("reg")
            .args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"])
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if !stderr.to_ascii_lowercase().contains("unable to find") {
                return Err(format!("registry_delete_failed: {}", stderr.trim()));
            }
        }
    }
    Ok(autostart_status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enable_args_quote_executable() {
        let args = build_enable_args(r"C:\Apps\QuietSentry Console.exe");
        assert_eq!(args[0], "add");
        assert_eq!(args[1], RUN_KEY);
        assert_eq!(args[3], VALUE_NAME);
        assert_eq!(args[7], "\"C:\\Apps\\QuietSentry Console.exe\"");
    }

    #[test]
    fn parses_reg_query_value_line() {
        let stdout = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    QuietSentryConsole    REG_SZ    \"C:\\Apps\\qs.exe\"\r\n\r\n";
        assert_eq!(
            parse_query_output(stdout),
            Some("\"C:\\Apps\\qs.exe\"".to_string())
        );
    }

    #[test]
    fn absent_registry_returns_none() {
        assert_eq!(parse_query_output("ERROR: The system was unable to find the specified registry key or value."), None);
    }
}
