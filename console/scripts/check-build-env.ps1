# 构建前检查 Rust/Tauri 侧的原生工具链是否齐备。
# 起因：本机只有 VS 2017 的 link.exe，没有 Windows SDK，链接时报
# LNK1181: 无法打开输入文件"kernel32.lib"，错误信息完全没提"你缺 SDK"。
# 这里把两样东西分别定位并给出可执行的修复指引。
$ErrorActionPreference = 'Stop'

function Write-Ok([string]$m) { Write-Host "  OK  $m" -ForegroundColor Green }
function Write-Bad([string]$m) { Write-Host "  X   $m" -ForegroundColor Red }

$failures = @()

Write-Host ""
Write-Host "[QuietSentry] 检查 console 原生构建依赖" -ForegroundColor Cyan

# ---------- 1. MSVC 链接器 ----------
# 注意：Git 自带的 usr\bin\link.exe 是 coreutils 的 link，不是链接器。
# 在 Git Bash 里构建时它会顶掉 MSVC 的 link.exe，报 "link: extra operand"，
# 所以这里必须按 .exe 全名 + 已知目录判断，不能只 Get-Command link。
$linkExe = $null
$linkCandidates = @()
$pf86 = ${env:ProgramFiles(x86)}
$vswhere = $null
if ($pf86) { $vswhere = Join-Path $pf86 'Microsoft Visual Studio\Installer\vswhere.exe' }
if ($vswhere -and (Test-Path -LiteralPath $vswhere)) {
    $roots = & $vswhere -products '*' -property installationPath 2>$null
    foreach ($root in $roots) {
        if (-not $root) { continue }
        $linkCandidates += Get-ChildItem -LiteralPath (Join-Path $root 'VC\Tools\MSVC') -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'bin\Hostx64\x64\link.exe' }
    }
}
if (-not $linkCandidates) {
    $linkCandidates = Get-ChildItem 'C:\Program Files (x86)\Microsoft Visual Studio' -Recurse -Filter 'link.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match 'Hostx64\\x64' } |
        ForEach-Object { $_.FullName }
}
foreach ($candidate in $linkCandidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $linkExe = $candidate; break }
}

if ($linkExe) {
    Write-Ok "MSVC 链接器 $linkExe"
} else {
    $failures += '未找到 MSVC 链接器。请安装 Visual Studio Build Tools 并勾选「使用 C++ 的桌面开发」。'
}

# ---------- 2. Windows SDK 导入库 ----------
$sdkLib = $null
$sdkRoots = @()
if ($pf86) { $sdkRoots += (Join-Path $pf86 'Windows Kits\10\Lib') }
if ($env:ProgramFiles) { $sdkRoots += (Join-Path $env:ProgramFiles 'Windows Kits\10\Lib') }
$sdkRoots = @($sdkRoots | Where-Object { Test-Path -LiteralPath $_ })

foreach ($root in $sdkRoots) {
    $hit = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        ForEach-Object { Join-Path $_.FullName 'um\x64\kernel32.lib' } |
        Where-Object { Test-Path -LiteralPath $_ } |
        Select-Object -First 1
    if ($hit) { $sdkLib = $hit; break }
}

if ($sdkLib) {
    Write-Ok "Windows SDK 导入库 $sdkLib"
} else {
    # 允许通过 LIB 指向自定义位置（历史做法，不推荐：这类目录体积大且不受版本管理）
    $fromEnv = @()
    if ($env:LIB) {
        $fromEnv = ($env:LIB -split ';') | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'kernel32.lib')) }
    }
    if ($fromEnv) {
        Write-Ok "LIB 环境变量提供的导入库 $($fromEnv -join ';')"
        Write-Host "  ..  这是手工兜底方案，建议改为安装 Windows SDK" -ForegroundColor Yellow
    } else {
        $failures += '未找到 Windows SDK 导入库（kernel32.lib）。请安装 Windows 10/11 SDK：Visual Studio Installer 勾选「使用 C++ 的桌面开发」，或运行 Windows SDK 独立安装包。'
    }
}

# ---------- 3. 产物目录 ----------
$targetDir = $null
try {
    # cargo 只从当前工作目录向上查找 .cargo/config.toml，与 --manifest-path 无关。
    # 本脚本可能从任意目录调用，必须先切到 console/，否则 target-dir 会退回
    # src-tauri\target 默认值，掩盖外置配置没有生效的事实。
    Push-Location (Split-Path -Parent $PSScriptRoot)
    try {
        $meta = & cargo metadata --format-version 1 --no-deps --manifest-path src-tauri\Cargo.toml --quiet | ConvertFrom-Json
        $targetDir = $meta.target_directory
    } finally {
        Pop-Location
    }
} catch { }
if ($targetDir) {
    Write-Ok "Rust 产物目录 $targetDir"
    if ($targetDir -like '*console\src-tauri\target*') {
        Write-Host "  ..  产物落在仓库内默认位置：外置配置 console\.cargo\config.toml 未生效" -ForegroundColor Yellow
    }
} else {
    Write-Host "  ..  无法解析 cargo 产物目录（cargo 不可用？）" -ForegroundColor Yellow
}

Write-Host ""
if ($failures.Count -gt 0) {
    foreach ($item in $failures) { Write-Bad $item }
    Write-Host ""
    throw 'console 原生构建依赖检查未通过'
}
Write-Host "  全部就绪" -ForegroundColor Green
Write-Host ""
