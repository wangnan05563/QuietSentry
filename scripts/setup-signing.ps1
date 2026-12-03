param(
    [string]$Subject = 'CN=QuietSentry Code'
)

# Authenticode 签名环境一键配置（路线 A：自签测试证书）。
# 做五件事：
#   1) 当前用户证书库查找/创建 CodeSigning 自签证书（复用已有的，不重复生成）
#   2) 把证书装入「当前用户」受信任根——仅本机生效，让本机 signtool verify 通过；
#      其他机器依然不认，这是自签与正式证书的本质区别
#   3) setx QUIETSENTRY_CERT_THUMBPRINT（build-pc.ps1 就认这一个变量）
#   4) 把 signtool 所在目录补进用户 PATH（缺失时）
#   5) release/ 里有便携 exe 时，复制一份到临时目录真实签名+验证，证明链路可用
# 撤销方法：
#   certmgr.msc -> 个人/受信任的根证书颁发机构 删除 CN=QuietSentry Code；
#   系统设置删 QUIETSENTRY_CERT_THUMBPRINT；PATH 里删掉 Windows Kits\10\bin 条目。
$ErrorActionPreference = 'Stop'

function Write-Ok([string]$m) { Write-Host "  OK  $m" -ForegroundColor Green }
function Write-Note([string]$m) { Write-Host "  ..  $m" -ForegroundColor Yellow }
function Write-Bad([string]$m) { Write-Host "  X   $m" -ForegroundColor Red }

function Resolve-Signtool {
    # 与 build-pc.ps1 同一策略：先 PATH，再按 Windows Kits 已知布局扫描（取最新版本）
    $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $roots = @("${env:ProgramFiles(x86)}\Windows Kits\10\bin", "$env:ProgramFiles\Windows Kits\10\bin")
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $hit = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
            Where-Object { Test-Path -LiteralPath $_ } |
            Select-Object -First 1
        if ($hit) { return $hit }
    }
    return $null
}

Write-Host ""
Write-Host "[QuietSentry] 配置 Authenticode 签名环境（自签测试证书）" -ForegroundColor Cyan

# ---------- 1. 证书 ----------
$cert = Get-ChildItem Cert:\CurrentUser\My -ErrorAction SilentlyContinue |
    Where-Object {
        ($_.Subject -like "$Subject*") -and
        ($_.EnhancedKeyUsageList | Where-Object { $_.ObjectId.Value -eq '1.3.6.1.5.5.7.3.3' })
    } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1

if ($cert) {
    Write-Ok "复用已有证书 $Subject（指纹 $($cert.Thumbprint)，到期 $($cert.NotAfter.ToString('yyyy-MM-dd'))）"
} else {
    $cert = New-SelfSignedCertificate `
        -Type CodeSigningCert `
        -Subject $Subject `
        -KeyUsage DigitalSignature `
        -KeyUsageProperty Sign `
        -KeyLength 3072 `
        -HashAlgorithm SHA256 `
        -CertStoreLocation Cert:\CurrentUser\My `
        -NotAfter (Get-Date).AddYears(5)
    Write-Ok "已创建自签证书 $Subject（指纹 $($cert.Thumbprint)，到期 $($cert.NotAfter.ToString('yyyy-MM-dd'))）"
}

# ---------- 2. 本机受信任根（仅当前用户） ----------
$inRoot = Get-ChildItem Cert:\CurrentUser\Root -ErrorAction SilentlyContinue |
    Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
if ($inRoot) {
    Write-Ok '证书已在当前用户受信任根中'
} else {
    $cerFile = Join-Path $env:TEMP 'quiet-sentry-code.cer'
    Export-Certificate -Cert $cert -FilePath $cerFile -Type CERT | Out-Null
    Import-Certificate -FilePath $cerFile -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
    Remove-Item -LiteralPath $cerFile -Force
    Write-Ok '证书已装入当前用户受信任根（仅本机生效；其他机器依然不可信）'
}

# ---------- 3. 环境变量 ----------
$tp = $cert.Thumbprint
cmd /c "setx QUIETSENTRY_CERT_THUMBPRINT $tp" | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Bad 'setx 失败，请手动设置 QUIETSENTRY_CERT_THUMBPRINT' }
else { Write-Ok "已设置用户环境变量 QUIETSENTRY_CERT_THUMBPRINT=$tp" }

# ---------- 4. signtool PATH ----------
$signtool = Resolve-Signtool
if (-not $signtool) {
    Write-Bad '未找到 signtool.exe：请安装 Windows SDK（bin 目录含 x64\signtool.exe）'
    exit 1
}
Write-Ok "signtool $signtool"
$signtoolDir = Split-Path -Parent $signtool
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($userPath -and ($userPath -split ';') -contains $signtoolDir) {
    Write-Ok 'signtool 目录已在用户 PATH 中'
} else {
    $newPath = if ($userPath) { "$userPath;$signtoolDir" } else { $signtoolDir }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Ok "signtool 目录已加入用户 PATH：$signtoolDir（重开终端生效）"
}

# ---------- 5. 真实试签一次（用 release/ 便携 exe 的临时副本） ----------
$releaseDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'release'
$portable = Get-ChildItem -LiteralPath $releaseDir -Filter '*portable.exe' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if ($portable) {
    $tmpExe = Join-Path $env:TEMP 'quiet-sentry-sign-test.exe'
    Copy-Item -LiteralPath $portable.FullName -Destination $tmpExe -Force
    & $signtool sign /sha1 $tp /fd sha256 /tr 'http://timestamp.digicert.com' /td sha256 $tmpExe | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Bad '试签失败：signtool sign 返回非 0'
        Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue
        exit 1
    }
    $verify = & $signtool verify /pa /v $tmpExe 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) {
        Write-Ok "试签成功并通过验证（样本：$($portable.Name) 的临时副本）"
    } else {
        Write-Note '签名已生成，但本机验证未通过：'
        Write-Host $verify
    }
    Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue
} else {
    Write-Note 'release/ 里没有便携 exe，跳过试签（下次 PC 构建时会真实签名）'
}

Write-Host ""
Write-Ok '签名环境配置完成。重开终端后双击 scripts\PC构建打包.bat 即可产出带签名的安装包。'
Write-Host ""
