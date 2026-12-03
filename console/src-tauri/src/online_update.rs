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
    // 下载优先走 Windows 自带的 curl.exe，并用 .part 临时文件做断点续传：
    // GitHub 出口偶发在接近完成时断开，下一次从已下载字节继续，避免整包重来。
    // 已存在且摘要匹配的安装包直接复用；错误只输出异常消息，不再回传整段脚本。
    let script = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) -join ''
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}
$target = $env:QS_UPDATE_FILE
$part = $target + '.part'
try {
  if (Test-Path -LiteralPath $target) {
    if ((Get-Sha256 $target) -eq $env:QS_UPDATE_SHA256) {
      Start-Process -FilePath $target
      exit 0
    }
    Remove-Item -LiteralPath $target -Force
  }
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if (-not $curl) {
    Invoke-WebRequest -UseBasicParsing -Uri $env:QS_UPDATE_URL -OutFile $target
    if ((Get-Sha256 $target) -ne $env:QS_UPDATE_SHA256) { throw "安装包 SHA-256 校验失败" }
    Start-Process -FilePath $target
    exit 0
  }
  for ($i = 0; $i -lt 30; $i++) {
    & $curl.Source -L --fail --silent --show-error --retry 2 --retry-delay 2 --connect-timeout 15 --max-time 300 -C - --output $part $env:QS_UPDATE_URL
    $code = $LASTEXITCODE
    if (Test-Path -LiteralPath $part) {
      if ((Get-Sha256 $part) -eq $env:QS_UPDATE_SHA256) {
        Move-Item -LiteralPath $part -Destination $target -Force
        Start-Process -FilePath $target
        exit 0
      }
      if ($code -eq 0) { Remove-Item -LiteralPath $part -Force }
    }
    if ($code -eq 33) { Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
  }
  throw "下载多次重试后仍未完整收尾"
} catch {
  if (Test-Path -LiteralPath $part) {
    Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $target) {
    Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
  }
  [Console]::Error.WriteLine("更新失败：$($_.Exception.Message)")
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
