param(
  [string]$CertificateThumbprint = $env:QUIETSENTRY_CERT_THUMBPRINT,
  [string]$UpdaterPrivateKey = $env:TAURI_SIGNING_PRIVATE_KEY,
  [string]$TimestampUrl = "http://timestamp.digicert.com"
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($CertificateThumbprint)) {
  throw "缺少 QUICKSTART: 请通过 QUIETSENTRY_CERT_THUMBPRINT 提供 Authenticode 证书指纹；未配置证书时不得发布安装包。"
}
if ([string]::IsNullOrWhiteSpace($UpdaterPrivateKey)) {
  throw "缺少 QUICKSTART: 请通过 TAURI_SIGNING_PRIVATE_KEY 提供 Tauri Updater 私钥；Updater 签名不可关闭。"
}

$console = Split-Path -Parent $PSScriptRoot
Push-Location $console
try {
  # 先确认原生工具链齐备：缺 Windows SDK 时 cargo 要到链接阶段才报
  # LNK1181: 无法打开输入文件"kernel32.lib"，前面几分钟编译全白费。
  & (Join-Path $PSScriptRoot 'check-build-env.ps1')

  $env:TAURI_SIGNING_PRIVATE_KEY = $UpdaterPrivateKey
  npm run tauri build -- --bundles nsis,msi
  if ($LASTEXITCODE -ne 0) { throw "Tauri 构建失败，保留旧版本。" }

  # 产物目录不再固定为 src-tauri\target：cargo 的 target-dir 已由
  # console/.cargo/config.toml 指到公共构建缓存盘。这里向 cargo 要真实路径，
  # 避免改配置后脚本还在老地方找安装包。
  $targetDir = $null
  try {
    $meta = & cargo metadata --format-version 1 --no-deps --manifest-path (Join-Path $console "src-tauri\Cargo.toml") --quiet | ConvertFrom-Json
    $targetDir = $meta.target_directory
  } catch {
    $targetDir = $null
  }
  if (-not $targetDir) { $targetDir = Join-Path $console "src-tauri\target" }

  $candidates = Get-ChildItem -Path (Join-Path $targetDir "release\bundle") -Recurse -File |
    Where-Object { $_.Extension -in ".msi", ".exe" -and $_.Name -notmatch "\.sig$" }
  if (-not $candidates) { throw "未找到 NSIS/MSI 安装包，构建产物不完整。" }

  $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if (-not $signtool) { throw "未找到 signtool.exe，请安装 Windows SDK 签名工具。" }

  foreach ($installer in $candidates) {
    & $signtool.Source sign /sha1 $CertificateThumbprint /fd sha256 /tr $TimestampUrl /td sha256 $installer.FullName
    if ($LASTEXITCODE -ne 0) { throw "Authenticode 签名失败：$($installer.Name)" }
    & $signtool.Source verify /pa /v $installer.FullName
    if ($LASTEXITCODE -ne 0) { throw "Authenticode 校验失败：$($installer.Name)" }
    Get-FileHash -Algorithm SHA256 -LiteralPath $installer.FullName |
      Select-Object Path, Hash |
      ConvertTo-Json |
      Set-Content -LiteralPath ($installer.FullName + ".sha256.json") -Encoding UTF8
  }
  Write-Output "签名安装包与 SHA-256 清单已生成；更新仍走 HTTPS 与 Updater 签名校验。"
}
finally {
  Pop-Location
}
