param(
    [switch]$SkipBuild,
    [switch]$Draft,
    [switch]$NoUpload,
    [switch]$SkipPc
)

# 一键发布：推进 patch -> 签名构建 APK 与 AAB -> 校验签名 -> 构建 PC exe 安装包
# （console / Tauri）-> 创建 GitHub Release。
# 任何一步失败都保留已生成产物，退出码非 0，交由人工判断而不是静默发布半成品。
. (Join-Path $PSScriptRoot 'build-lib.ps1')

function Get-KeystoreProps {
    $file = Join-Path $script:ProjectRoot 'keystore.properties'
    if (-not (Test-Path $file)) {
        throw @'
缺少 keystore.properties。请先创建发布密钥（密钥文件与配置均不进版本库）：

  keytool -genkeypair -v -keystore release.jks -alias quiet-sentry ^
    -keyalg RSA -keysize 2048 -validity 10000

然后把 keystore.properties.example 复制为 keystore.properties，填入 storeFile、
storePassword、keyAlias、keyPassword。仅本地使用，切勿提交。
'@
    }
    $props = @{}
    # PowerShell 5.1 对无 BOM 的 UTF-8 文件按 ANSI 解码，中文注释会把换行吞掉，
    # 导致注释与下一行配置粘连；这里显式指定 UTF8，避免注释语言影响解析
    foreach ($line in Get-Content $file -Encoding UTF8) {
        if ($line -match '^\s*#' -or $line -notmatch '=') { continue }
        $key, $value = $line -split '=', 2
        $props[$key.Trim()] = $value.Trim()
    }
    foreach ($required in @('storeFile', 'storePassword', 'keyAlias', 'keyPassword')) {
        if (-not $props[$required]) { throw "keystore.properties 缺少 $required" }
        if ($props[$required] -match '^<.*>$') { throw "keystore.properties 仍为占位符：$required" }
    }
    return $props
}

function Get-ApkSigner {
    $sdk = Resolve-AndroidSdk
    if (-not $sdk) { return $null }
    $buildTools = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending
    foreach ($tool in $buildTools) {
        $signer = Join-Path $tool.FullName 'apksigner.bat'
        if (Test-Path $signer) { return $signer }
    }
    return $null
}

function Get-RepoSlug {
    $remote = & git -C $script:ProjectRoot remote get-url origin 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $remote) { return $null }
    if ($remote -match 'github\.com[:/]([^/]+/[^/.]+)(\.git)?$') { return $Matches[1] }
    return $null
}

function New-ReleaseNotes {
    # 发布记录必须走「python 写 UTF-8 文件 → 按文件发布」这条链路：
    # PowerShell 5.1 捕获原生命令输出时按控制台代码页解码（中文 Windows 是 GBK），
    # git log 里的中文会先变成乱码，再被原样发到 GitHub。参考 MTask 的实现。
    param(
        [Parameter(Mandatory)][string]$VersionName,
        [Parameter(Mandatory)][string]$Tag,
        [string]$ApkName = '',
        [string]$AabName = '',
        [string]$ExeName = '',
        [string]$PortableName = ''
    )

    $generator = Join-Path $PSScriptRoot 'gen-release-notes.py'
    if (-not (Test-Path -LiteralPath $generator)) { throw "缺少发布记录生成脚本：$generator" }

    $python = Get-Command python -ErrorAction SilentlyContinue
    if (-not $python) {
        throw '未找到 python：发布记录必须由它按 UTF-8 生成，PowerShell 直接拼 git 输出会产生乱码。请安装 python 并加入 PATH。'
    }

    $notesFile = Join-Path (Get-ReleaseDir) "release-notes-$VersionName.md"
    # python 会把 "release notes -> ..." 打到 stdout；这里必须吞掉，
    # 否则函数返回值会变成「日志 + 路径」数组，后面 ReadAllText 报 Illegal characters in path
    $null = & $python.Source $generator $Tag $notesFile $ApkName $AabName $ExeName $PortableName
    if ($LASTEXITCODE -ne 0) { throw "发布记录生成失败（python 退出码 $LASTEXITCODE）" }
    if (-not (Test-Path -LiteralPath $notesFile)) { throw "发布记录未生成：$notesFile" }

    # 落盘后再核一次：必须是 UTF-8 无 BOM，带 BOM 时 GitHub 可能把首行渲染成异常字符
    $bytes = [System.IO.File]::ReadAllBytes($notesFile)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        throw "发布记录带 UTF-8 BOM：$notesFile"
    }
    $text = [System.IO.File]::ReadAllText($notesFile, (New-Object System.Text.UTF8Encoding($false)))
    if ($ApkName -and $text -notmatch '[\u4e00-\u9fff]') {
        Write-Note '发布记录里没有中文字符，请确认 git 提交说明本身是否为中文'
    }

    Write-Ok "发布记录 $notesFile（$([math]::Round($bytes.Length / 1KB, 1)) KB，UTF-8 无 BOM）"
    return $notesFile
}

try {
    Write-Step '一键发布'
    Assert-BuildDependencies
    $props = Get-KeystoreProps
    $keystorePath = Join-Path $script:ProjectRoot $props['storeFile']
    if (-not (Test-Path $keystorePath)) { throw "密钥库不存在：$keystorePath" }
    Write-Ok "发布密钥 $($props['storeFile'])（alias $($props['keyAlias'])）"

    if ($SkipBuild) {
        # 联动 打包构建：复用 release/ 里那套产物，但先按构建清单校验变体、文件与提交，
        # 避免把 debug 包、被删掉的包或另一个提交构建的包当成 release 发出去
        $built = Read-BuildManifest -RequiredVariant 'release'
        Write-Note "复用 打包构建 产物：$($built.VersionName)（构建于 $($built.BuiltAt)，commit $($built.Commit)）"
        $versionName = $built.VersionName
        $tag = "v$versionName"
        $apk = $built.Apk
        $aab = $built.Aab
    } else {
        # 与 scripts\build.ps1 -Variant release 走同一条构建链，产物命名与清单格式完全一致
        $built = Invoke-BuildChain -Variant 'release' -Clean -IncludeBundle -SkipDependencyCheck
        $versionName = $built.VersionName
        $tag = $built.Tag
        $apk = $built.Apk
        $aab = $built.Aab
    }

    if (-not $apk) { throw "未找到 release APK，请先构建或去掉 -SkipBuild（产物目录：$(Get-ReleaseDir)）" }
    if (-not $aab) { throw "未找到 release AAB，请先构建或去掉 -SkipBuild（产物目录：$(Get-ReleaseDir)）" }

    Write-Step '校验 APK 签名'
    $signer = Get-ApkSigner
    if (-not $signer) { throw '未找到 apksigner，请安装 build-tools' }
    & $signer verify --print-certs $apk
    if ($LASTEXITCODE -ne 0) { throw 'APK 签名校验失败' }
    Write-Ok '签名有效'

    $apkInfo = Get-Item $apk
    $aabInfo = Get-Item $aab
    Write-Ok "APK $([math]::Round($apkInfo.Length / 1MB, 2)) MB：$($apkInfo.FullName)"
    Write-Ok "AAB $([math]::Round($aabInfo.Length / 1MB, 2)) MB：$($aabInfo.FullName)"

    # ---- PC exe 安装包（console / Tauri）----
    # Android 构建已在前一步把 patch 推进到位，PC 侧读同一份根 package.json，
    # 保证同一批产物版本号一致。PC 构建只向 release/ 追加产物，不清空顶层。
    $pcExe = $null
    $pcPortable = $null
    if ($SkipPc) {
        Write-Note '已指定 -SkipPc：跳过 PC 安装包'
    } else {
        Write-Step 'PC 安装包（console / Tauri）'
        $pcBuilt = $null
        if ($SkipBuild) {
            # -SkipBuild 复用现有产物：PC 清单齐全且产物在盘上就直接复用；
            # 与 Android 侧「缺失即报错」不同，PC 缺失时补一次构建，保证发布一定有一套
            $pcBuilt = Read-PcManifest
            if ($pcBuilt) {
                Write-Note "复用 PC 打包产物：$($pcBuilt.VersionName)（构建于 $($pcBuilt.BuiltAt)，commit $($pcBuilt.Commit)）"
            } else {
                Write-Note 'release/ 里没有可复用的 PC 产物，现补一次 PC 构建'
            }
        }
        if (-not $pcBuilt) {
            & (Join-Path $PSScriptRoot 'build-pc.ps1')
            if ($LASTEXITCODE -ne 0) { throw 'PC 安装包构建失败' }
            $pcBuilt = Read-PcManifest
        }
        if (-not $pcBuilt) { throw 'PC 安装包清单缺失：release\pc-build-info.json 不存在或登记的产物不全' }
        $pcExe = $pcBuilt.SetupExe
        $pcPortable = $pcBuilt.Portable
        if ($pcBuilt.VersionName -ne $versionName) {
            Write-Note "PC 安装包版本 $($pcBuilt.VersionName) 与 Android 版本 $versionName 不一致，发布前请核对"
        }
        $pcExeInfo = Get-Item -LiteralPath $pcExe
        Write-Ok "PC 安装包 $([math]::Round($pcExeInfo.Length / 1MB, 2)) MB：$($pcExeInfo.FullName)"
        if ($pcPortable) {
            $pcPInfo = Get-Item -LiteralPath $pcPortable
            Write-Ok "PC 便携版 $([math]::Round($pcPInfo.Length / 1MB, 2)) MB：$($pcPInfo.FullName)"
        }
    }

    if ($NoUpload) {
        Write-Note '已指定 -NoUpload：产物留在本地，未创建 GitHub Release'
        exit 0
    }

    $slug = Get-RepoSlug
    if (-not $slug) {
        Write-Note '未配置 GitHub origin，跳过发布。产物已生成，可手动上传。'
        Write-Host '  配置远端后重试：git remote add origin https://github.com/<owner>/<repo>.git'
        exit 0
    }

    # 发布记录由 python 生成 UTF-8 文件，不再用 git log | Out-String 拼字符串
    $exeAssetName = if ($pcExe) { (Get-Item -LiteralPath $pcExe).Name } else { '' }
    $portableAssetName = if ($pcPortable) { (Get-Item -LiteralPath $pcPortable).Name } else { '' }
    $notesFile = New-ReleaseNotes -VersionName $versionName -Tag $tag `
        -ApkName $apkInfo.Name -AabName $aabInfo.Name `
        -ExeName $exeAssetName -PortableName $portableAssetName

    $gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($gh) {
        Write-Step "使用 gh 发布 $tag 到 $slug"
        $ghArgs = @('release', 'create', $tag, $apk, $aab)
        if ($pcExe) { $ghArgs += $pcExe }
        if ($pcPortable) { $ghArgs += $pcPortable }
        $ghArgs += @('--title', $tag, '--notes-file', $notesFile, '--repo', $slug)
        if ($Draft) { $ghArgs += '--draft' }
        & $gh.Source @ghArgs
        if ($LASTEXITCODE -ne 0) { throw 'gh release create 失败' }
        Write-Ok "已发布：https://github.com/$slug/releases/tag/$tag"
        exit 0
    }

    $token = if ($env:GITHUB_TOKEN) { $env:GITHUB_TOKEN } elseif ($env:GH_TOKEN) { $env:GH_TOKEN } else { '' }
    if (-not $token) {
        Write-Note '未安装 gh 且未设置 GITHUB_TOKEN，跳过发布。产物已生成，可手动上传。'
        Write-Host '  安装 gh：winget install GitHub.cli；或设置 GITHUB_TOKEN 后重跑。'
        exit 0
    }

    Write-Step "使用 GitHub REST API 发布 $tag 到 $slug"
    $headers = @{
        Authorization          = "token $token"
        Accept                 = 'application/vnd.github+json'
        'User-Agent'           = 'QuietSentry-release'
        'X-GitHub-Api-Version' = '2022-11-28'
    }
    # 从文件按 UTF-8 读进 body：不让 PowerShell 的默认编码参与，body 再整体按 UTF-8 编码发送
    $notesText = [System.IO.File]::ReadAllText($notesFile, (New-Object System.Text.UTF8Encoding($false)))
    if (-not $notesText) { $notesText = "Release $tag" }
    $body = @{
        tag_name   = $tag
        name       = $tag
        body       = $notesText
        draft      = [bool]$Draft
        prerelease = $false
    } | ConvertTo-Json -Depth 4
    $release = Invoke-RestMethod -Method Post `
        -Uri "https://api.github.com/repos/$slug/releases" `
        -Headers $headers `
        -ContentType 'application/json; charset=utf-8' `
        -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
    Write-Ok "Release 已创建（id $($release.id)）"

    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) { throw '未找到 curl.exe，无法上传产物' }
    $assets = @(
        @{ Path = $apk; Name = $apkInfo.Name; Type = 'application/vnd.android.package-archive' },
        @{ Path = $aab; Name = $aabInfo.Name; Type = 'application/octet-stream' }
    )
    if ($pcExe) {
        $assets += @{ Path = $pcExe; Name = $exeAssetName; Type = 'application/x-msdownload' }
    }
    if ($pcPortable) {
        $assets += @{ Path = $pcPortable; Name = $portableAssetName; Type = 'application/x-msdownload' }
    }
    foreach ($asset in $assets) {
        Write-Note "上传 $($asset.Name)"
        & $curl.Source -sS -X POST `
            -H "Authorization: token $token" `
            -H "Content-Type: $($asset.Type)" `
            --data-binary "@$($asset.Path)" `
            "https://uploads.github.com/repos/$slug/releases/$($release.id)/assets?name=$($asset.Name)"
        if ($LASTEXITCODE -ne 0) { throw "上传 $($asset.Name) 失败" }
        Write-Host ""
    }
    Write-Ok "已发布：https://github.com/$slug/releases/tag/$tag"
    Write-Host ""
} catch {
    Write-Fail $_.Exception.Message
    exit 1
}
