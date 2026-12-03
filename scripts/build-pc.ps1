param(
    [switch]$ForceInstall,
    [switch]$SkipPortable
)

# PC 构建打包（console / Tauri）：依赖检查 -> npm install（按需） -> 版本对齐 Android ->
# tauri build 产出 NSIS exe 安装包 -> 可选 Authenticode 签名 -> 产物复制到 release/ ->
# 写 pc-build-info.json。
#
# 与 Android 侧共用 build-lib.ps1 的产物目录与工具函数，但不清空 release/ 顶层：
# 一键发布按「Android 构建在前、PC 构建在后」编排，各自追加自己的产物；
# 单独运行本脚本时同样只追加，不会误删 Android 侧已有产物。
. (Join-Path $PSScriptRoot 'build-lib.ps1')

$script:ConsoleDir = Join-Path $script:ProjectRoot 'console'

function New-PcArtifactName {
    param(
        [Parameter(Mandatory)][string]$VersionName,
        [ValidateSet('setup', 'portable')][string]$Kind
    )
    $safe = $VersionName -replace '[\\/:*?"<>|]', '-'
    $suffix = if ($Kind -eq 'portable') { '-portable.exe' } else { '-x64-setup.exe' }
    return "QuietSentry-Console-$safe$suffix"
}

function Resolve-NpmCommand {
    # npm 在 Windows 上是 npm.cmd；Git Bash 环境里还可能有同名 shim，
    # 显式按 npm.cmd 找，避免调到非 Windows 入口
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command npm -ErrorAction SilentlyContinue }
    return $cmd
}

function Resolve-Signtool {
    # PATH 上找不到时按 Windows Kits 已知布局扫描（bin\<版本>\x64\signtool.exe，取最新），
    # 避免依赖用户 PATH 是否恰好包含 signtool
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

function Get-ConsoleTargetDir {
    # cargo 只从当前工作目录向上查找 .cargo/config.toml，target-dir 由
    # console/.cargo/config.toml 外置到公共缓存盘。这里向 cargo 要真实路径，
    # 配置换盘后脚本不用改（与 console/scripts/build-signed.ps1 同一策略）。
    # 注意：必须先切到 console/ 再调 cargo metadata——项目根下没有 .cargo/config.toml，
    # 不切换会拿到默认 target 路径，后面就找不到安装包。
    $targetDir = $null
    Push-Location $script:ConsoleDir
    try {
        $meta = & cargo metadata --format-version 1 --no-deps `
            --manifest-path src-tauri\Cargo.toml --quiet |
            ConvertFrom-Json
        $targetDir = $meta.target_directory
    } catch {
        $targetDir = $null
    } finally {
        Pop-Location
    }
    if (-not $targetDir) { $targetDir = Join-Path $script:ConsoleDir 'src-tauri\target' }
    return $targetDir
}

try {
    Write-Step 'PC 构建打包（console / Tauri）'
    if (-not (Test-Path -LiteralPath $script:ConsoleDir)) {
        throw "缺少 console 目录：$($script:ConsoleDir)"
    }

    # ---------- 1. 工具链与前端依赖 ----------
    Write-Step '检查 PC 构建依赖'
    $failures = @()
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($node) { Write-Ok "node $($node.Source)" } else { $failures += '未找到 node，请安装 Node.js 并加入 PATH。' }
    $npm = Resolve-NpmCommand
    if ($npm) { Write-Ok "npm ($($npm.Source))" } else { $failures += '未找到 npm，请安装 Node.js 并加入 PATH。' }
    $cargo = Get-Command cargo -ErrorAction SilentlyContinue
    if ($cargo) { Write-Ok "cargo $($cargo.Source)" } else { $failures += '未找到 cargo，请安装 Rust 工具链（rustup）。' }
    if ($failures.Count -gt 0) {
        Write-Host ""
        foreach ($item in $failures) { Write-Fail $item }
        throw 'PC 构建依赖检查未通过'
    }

    # MSVC 链接器与 Windows SDK 缺失时要在编译前拦住，否则 cargo 链接阶段才报
    # LNK1181，前面几分钟编译全白费（console/scripts/check-build-env.ps1 已实现该检查）
    & (Join-Path $script:ConsoleDir 'scripts\check-build-env.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'console 原生构建依赖检查未通过' }

    $nodeModules = Join-Path $script:ConsoleDir 'node_modules'
    if ($ForceInstall -or -not (Test-Path -LiteralPath $nodeModules)) {
        Write-Step '安装前端依赖（npm install）'
        & $npm.Source install --no-audit --no-fund --prefix $script:ConsoleDir
        if ($LASTEXITCODE -ne 0) { throw "npm install 失败（退出码 $LASTEXITCODE）" }
    } else {
        Write-Note 'node_modules 已存在，跳过 npm install（-ForceInstall 可强制重装）'
    }

    # ---------- 2. 版本对齐 Android ----------
    # 根 package.json 是版本唯一来源：一键发布先跑 Android 构建推进 patch，
    # PC 构建随后读同一份文件，保证同一批产物版本号一致。
    # 单独运行 PC 构建时复用当前 patch，不自行推进（避免与 Android 侧各自递增错开）。
    $meta = Get-Content $script:PackageJson -Raw | ConvertFrom-Json
    $version = if ($meta.version) { [string]$meta.version } else { '0.1.0' }
    $patch = if ($meta.build -and $meta.build.patch) { [string]$meta.build.patch } else { '' }
    $versionName = if ($patch) { "$version-$patch" } else { $version }
    Write-Ok "版本 $versionName（与 Android 同源：根 package.json）"

    # Tauri 的 version 用覆盖配置传入（合法 semver：version-patch 是 prerelease 形式），
    # 不改 console/src-tauri/tauri.conf.json，避免源文件被构建流程反复改写
    $pcBuildRoot = Join-Path (Get-BuildRoot) 'pc'
    New-Item -ItemType Directory -Path $pcBuildRoot -Force | Out-Null
    $overrideFile = Join-Path $pcBuildRoot 'tauri-override.json'
    $override = @{ version = $versionName } | ConvertTo-Json -Depth 3
    [System.IO.File]::WriteAllText($overrideFile, $override, (New-Object System.Text.UTF8Encoding($false)))

    # ---------- 3. tauri build（NSIS exe 安装包） ----------
    # 只产 NSIS exe：用户要求的「exe 版安装包」。MSI 的 ProductVersion 只接受纯数字，
    # version-patch 形式会被 WiX 拒绝，所以不纳入默认产物。
    Write-Step '执行 tauri build（NSIS exe）'
    Push-Location $script:ConsoleDir
    try {
        & $npm.Source run tauri build -- --bundles nsis --config $overrideFile
        if ($LASTEXITCODE -ne 0) { throw "tauri build 失败（退出码 $LASTEXITCODE）" }
    } finally {
        Pop-Location
    }

    # ---------- 4. 定位构建产物 ----------
    $targetDir = Get-ConsoleTargetDir
    $nsisDir = Join-Path $targetDir 'release\bundle\nsis'
    $setup = Get-ChildItem -LiteralPath $nsisDir -Filter '*-setup.exe' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch '\.sig$' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $setup) { throw "未找到 NSIS 安装包（$nsisDir 下没有 *-setup.exe）" }

    $sourcePortable = $null
    if (-not $SkipPortable) {
        # 免安装便携版：cargo 编译出的裸 exe，适合绿色部署；需系统已有 WebView2
        $portablePath = Join-Path $targetDir 'release\quietsentry-console.exe'
        if (Test-Path -LiteralPath $portablePath) { $sourcePortable = $portablePath }
        else { Write-Note "未找到便携版 exe（$portablePath），本次只产出安装包" }
    }

    # ---------- 5. Authenticode 签名（可选） ----------
    # 配置 QUIETSENTRY_CERT_THUMBPRINT 才签名；未配置时跳过并明确提示，
    # 内网使用可接受，公开发布前必须签名（与 console/scripts/build-signed.ps1 同一约定）。
    # signtool 按 PATH -> Windows Kits 已知目录解析；时间戳可用 QUIETSENTRY_TIMESTAMP_URL 覆盖。
    $thumbprint = $env:QUIETSENTRY_CERT_THUMBPRINT
    $signtool = Resolve-Signtool
    $tsUrl = if ($env:QUIETSENTRY_TIMESTAMP_URL) { $env:QUIETSENTRY_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }
    $signed = $false
    if ($thumbprint -and $signtool) {
        Write-Step 'Authenticode 签名'
        $targets = @($setup.FullName) + @($sourcePortable) | Where-Object { $_ }
        foreach ($item in $targets) {
            & $signtool sign /sha1 $thumbprint /fd sha256 /tr $tsUrl /td sha256 $item
            if ($LASTEXITCODE -ne 0) { throw "Authenticode 签名失败：$(Split-Path -Leaf $item)" }
            & $signtool verify /pa /v $item | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Authenticode 校验失败：$(Split-Path -Leaf $item)" }
        }
        $signed = $true
        Write-Ok "已签名（证书指纹 $thumbprint，时间戳 $tsUrl）"
    } else {
        if (-not $thumbprint) {
            Write-Note '未设置 QUIETSENTRY_CERT_THUMBPRINT：跳过 Authenticode 签名（运行 scripts\签名环境配置.bat 可一键配置；公开发布前必须签名）'
        } else {
            Write-Note '未找到 signtool.exe：跳过 Authenticode 签名（请安装 Windows SDK 签名工具）'
        }
    }

    # ---------- 6. 产物复制到 release/ 并写清单 ----------
    $artifacts = @()
    $exeName = New-PcArtifactName -VersionName $versionName -Kind 'setup'
    $exe = Publish-Artifact -Path $setup.FullName -Name $exeName
    $artifacts += @{ file = $exeName; source = $setup.FullName; type = 'setup' }
    Write-Ok "安装包 $exe（$([math]::Round($setup.Length / 1MB, 2)) MB）"

    $portableName = ''
    $portable = ''
    if ($sourcePortable) {
        $portableName = New-PcArtifactName -VersionName $versionName -Kind 'portable'
        $portable = Publish-Artifact -Path $sourcePortable -Name $portableName
        $artifacts += @{ file = $portableName; source = $sourcePortable; type = 'portable' }
        Write-Ok "便携版 $portable（$([math]::Round((Get-Item -LiteralPath $sourcePortable).Length / 1MB, 2)) MB）"
    }

    $git = Get-GitHead
    $builtAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    Write-PcManifest -Data @{
        product     = 'QuietSentry-Console'
        versionName = $versionName
        builtAt     = $builtAt
        commit      = $git.Head
        dirty       = $git.Dirty
        signed      = $signed
        artifacts   = $artifacts
    } | Out-Null
    Write-Ok "清单 pc-build-info.json 已更新（commit $($git.Head)）"

    Write-Step 'PC 构建完成'
    Write-Ok "产物目录: $(Get-ReleaseDir)"
    Write-Host ""
} catch {
    Write-Fail $_.Exception.Message
    exit 1
}
