use std::path::PathBuf;
use std::process::Command;

/// T06952：在线更新真正的“下载 + 校验 + 启动安装器”由主进程完成。
///
/// 前端只传 GitHub Release 的资产地址、摘要和文件名；这里再次校验来源仓库、
/// 扩展名与摘要格式，避免渲染层被注入后把任意本地路径交给安装器。
/// 下载使用 Windows 自带的 Invoke-WebRequest，不新增 TLS/HTTP 依赖；
/// 摘要不一致时删除临时文件并拒绝启动。
const REPO_PREFIX: &str = "https://github.com/wangnan05563/QuietSentry/releases/download/";

fn valid_url(url: &str) -> bool {
    url.starts_with(REPO_PREFIX)
        && !url.contains(char::is_whitespace)
        && (url.ends_with(".exe") || url.ends_with(".msi"))
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_file_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && (value.ends_with(".exe") || value.ends_with(".msi"))
}

fn update_dir() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA")
        .or_else(|_| std::env::var("TEMP"))
        .map_err(|_| "无法定位本地更新目录".to_string())?;
    let dir = PathBuf::from(base).join("QuietSentry").join("updates");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建更新目录失败：{error}"))?;
    Ok(dir)
}

fn download_and_launch(url: &str, sha256: &str, file_name: &str) -> Result<String, String> {
    if !valid_url(url) {
        return Err("更新地址不是内置仓库的 Releases 资产".into());
    }
    if !valid_sha256(sha256) {
        return Err("SHA-256 摘要格式无效".into());
    }
    if !valid_file_name(file_name) {
        return Err("安装包文件名不安全".into());
    }
    let target = update_dir()?.join(file_name);
    let script = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Invoke-WebRequest -UseBasicParsing -Uri $env:QS_UPDATE_URL -OutFile $env:QS_UPDATE_FILE
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $env:QS_UPDATE_FILE).Hash.ToLowerInvariant()
  if ($actual -ne $env:QS_UPDATE_SHA256) { throw "SHA256 mismatch" }
  Start-Process -FilePath $env:QS_UPDATE_FILE
} catch {
  if (Test-Path -LiteralPath $env:QS_UPDATE_FILE) {
    Remove-Item -LiteralPath $env:QS_UPDATE_FILE -Force -ErrorAction SilentlyContinue
  }
  Write-Error $_
  exit 1
}
"#;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .env("QS_UPDATE_URL", url)
        .env("QS_UPDATE_FILE", &target)
        .env("QS_UPDATE_SHA256", sha256.to_lowercase());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command
        .output()
        .map_err(|error| format!("无法启动下载进程：{error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = format!("{stdout}{stderr}");
        return Err(format!(
            "下载或校验失败：{}",
            detail.trim().chars().take(300).collect::<String>()
        ));
    }
    Ok(format!("安装器已启动：{}", target.display()))
}

#[tauri::command]
pub async fn online_update_install(
    url: String,
    sha256: String,
    file_name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || download_and_launch(&url, &sha256, &file_name))
        .await
        .map_err(|error| format!("更新任务异常：{error}"))?
}
