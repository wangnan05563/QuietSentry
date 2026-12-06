# 构建产物目录说明（T04714）

| 项目 | 内容 |
| --- | --- |
| 对应任务 | MTask T04714 构建脚本优化：产物集中至 release 目录 |
| 日期 | 2026-11-09（2026-11-15 修订：Gradle 中间产物并入 `release/.build`） |
| 适用范围 | `scripts/` 下的构建、安装与发布脚本 |
| 产物目录 | 项目根 `release/`，所有可重建产物的唯一目录，已被 `.gitignore` 忽略 |

## 1 结论

所有可重建产物统一写入项目根的 `release/`：顶层是最终交付物（APK、AAB、`build-info.json`），
`release/.build/` 下是 Gradle 中间产物、报告、项目缓存与 SonarScanner 工作目录。
删除整个 `release/` 后，重新执行构建或发布入口即可完整重建，无需手工创建目录，也不会影响源码与
Gradle 依赖缓存（依赖缓存仍在 `GRADLE_USER_HOME`）。

Gradle 输出目录不再留在模块下：`gradle.properties` 的 `qs.buildDir=release/.build` 是唯一前缀，
根工程与 `:app` 模块的 `layout.buildDirectory` 都从它派生（`.build/root`、`.build/app`），
PowerShell 侧 `Get-BuildRoot` 读同一行，两端不会漂移。构建命令额外带
`--project-cache-dir=release/.build/gradle`，Kotlin 会话缓存由
`kotlin.project.persistent.dir` 指到 `.build/kotlin`；`build-lib.ps1` 执行时会额外传绝对路径
`-Pkotlin.project.persistent.dir=<release>\.build\kotlin`，覆盖 `gradle.properties` 的相对值，避免 Gradle daemon 工作目录漂移。Scanner 工作目录由
`sonar.working.directory` 指到 `.build/scannerwork`——项目根不再产生 `app/build`、`.gradle`、
`.kotlin`、`.scannerwork` 这些散落目录。

## 2 目录结构

```text
release/
├── QuietSentry-<versionName>-debug.apk      # build.ps1 -Variant debug
├── QuietSentry-<versionName>-release.apk    # release.ps1（与 AAB 同批）
├── QuietSentry-<versionName>.aab
├── build-info.json                          # 版本、variant、构建时间、Gradle 源文件路径
└── .build/                                  # 可重建的中间产物（日常构建保留，全量清理时一起删）
    ├── app/                                 # :app 模块构建目录（classes、outputs、reports、jacoco）
    ├── root/                                # 根工程构建目录
    ├── gradle/                              # Gradle 项目级缓存（--project-cache-dir）
    ├── kotlin/                              # Kotlin 编译会话缓存
    └── scannerwork/                         # SonarScanner 工作目录
```

版本名中的文件名非法字符（路径分隔符、冒号、问号等）统一替换为 `-`。

## 3 改动清单

| 文件 | 改动 |
| --- | --- |
| `.gitignore` | 新增 `release/`、`.scannerwork/`，构建产物不进版本库 |
| `gradle.properties` | 新增 `qs.buildDir=release/.build`（唯一前缀）与 `kotlin.project.persistent.dir` |
| `build.gradle.kts` / `app/build.gradle.kts` | `layout.buildDirectory` 从 `qs.buildDir` 派生到 `.build/root`、`.build/app` |
| `sonar-project.properties` | 编译产物、覆盖率报告、Scanner 工作目录路径改到 `release/.build` |
| `scripts/build-lib.ps1` | 新增 `Get-BuildRoot`；`Find-GradleApk`/`Find-GradleBundle` 改读 `.build/app`；`Reset-ReleaseDir` 保留 `.build`；`Invoke-GradleTask` 增加 `--project-cache-dir` |
| `scripts/build.ps1` | 构建前清空顶层交付物；构建后复制 APK、写 `build-info.json`；报告产物路径 |
| `scripts/release.ps1` | 构建前清空顶层交付物；构建后复制 APK + AAB 并写清单；验签与上传改读 `release/`；`-SkipBuild` 复用已有产物且不清空 |
| `scripts/push.ps1` | 逻辑不变：经 `Find-Apk` 自动改读 `release/` |
| `scripts/build-and-push.ps1` | 逻辑不变：串联 `build.ps1` + `push.ps1`，两段都走 `release/` |
| `scripts/clean.ps1` + `清理构建产物.bat` | 新增全量清理入口：停 Gradle 守护进程后删 `release/` 与历史遗留目录 |
| `docs/09-构建产物与release目录.md` | 本说明 |

### 公共函数（`build-lib.ps1`）

| 函数 | 作用 |
| --- | --- |
| `Get-BuildRoot` | 读 `gradle.properties` 的 `qs.buildDir`，返回 Gradle 构建根（默认 `release/.build`） |
| `Get-ReleaseDir` | 返回项目根下 `release` 路径（由 `$PSScriptRoot` 推导，无硬编码盘符） |
| `Reset-ReleaseDir` | 清空顶层交付物，保留 `.build` 内的编译缓存；目录不存在时创建；构建 / 发布入口开头调用 |
| `New-ArtifactName` | 由版本名 + variant + 扩展名生成规范文件名 |
| `Publish-Artifact` | 把 Gradle 产物复制到 `release/`，返回目标路径 |
| `Write-ReleaseManifest` | 写无 BOM 的 `build-info.json` |
| `Find-GradleApk` / `Find-GradleBundle` | 只从 `release/.build/app/outputs` 找 Gradle 原始产物，供复制使用 |
| `Find-Apk` / `Find-Bundle` | 只从 `release/` 顶层找最终产物，供安装与发布使用 |

职责分离的意义：安装与发布入口不会再误用 `.build` 里的旧包；构建入口也不会把中间目录当成交付物。

## 4 清理与幂等

- `build.ps1` 与 `release.ps1`（不带 `-SkipBuild`）在依赖检查通过后、Gradle 执行前调用 `Reset-ReleaseDir`，
  它只删顶层交付物、保留 `.build`：目录里始终只有本轮的一套产物，同时不会让每次构建都退化成全量编译。
  依赖检查失败时不清空，避免白白删掉上一轮可用产物。
- 需要连中间产物一起清时，删整个 `release/`，或执行 `scripts\清理构建产物.bat`（会先 `gradle --stop`
  释放占用，再删 `release/`、`app/build`、`build`、`.gradle`、`.kotlin`、`.scannerwork` 等历史遗留目录）。
- `release.ps1 -SkipBuild` 的语义是「复用现有产物直接发布」，此时**不清空**，否则会删掉自己要发布的文件；
  若 `release/` 缺失会明确报错提示先构建。
- 重复运行同一入口（不带 `-SkipBuild`）：先清空顶层再重新构建，目录内只保留本轮产物、结构一致；
  但 `Step-BuildPatch` 会递增 `build.buildNumber`（versionCode）与 `build.patch`，产物文件名随之变化
  （如 `0.1.0-20261110.1` → `0.1.0-20261112.1`），因此「幂等」指**目录重建与产物结构一致**，而非文件同名。
- `release.ps1 -SkipBuild` 是严格幂等的入口：不清空、不推进版本，只做验签与发布，重复运行产物字节不变
  （T05207 实测：连续两次 SHA256 全等）。
- `build-info.json` 的 `builtAt` 反映最后一次构建时间。
- `push.ps1`、`build-and-push.ps1` 不清理目录——安装动作不应删除产物。

## 5 使用与验证

```powershell
# 构建 debug（产物写入 release/，中间产物写入 release/.build/）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 -Variant debug -SkipPatch

# 安装到设备（从 release/ 读取）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\push.ps1 -Variant debug

# 一键发布（构建 + 验签 + 上传，产物写入 release/）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -NoUpload

# 直接用「打包构建」产出的那套发布（读 build-info.json 校验，不重新构建）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -SkipBuild -NoUpload

# 全量清理：停守护进程后删掉 release/ 与所有历史遗留构建目录
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\clean.ps1
```

自检顺序：构建 → 断言 `release/` 内 APK 与 `build-info.json` 存在、且 `release/.build/app/outputs`
有 Gradle 原始产物 → 断言项目根没有重新出现 `app/build`、`.gradle`、`.kotlin` → 删除 `release/` →
重新构建并断言同样齐全 → 以 `-SkipBuild -NoUpload` 运行发布脚本，断言能找到 `release/` 下的 APK 与 AAB。

### 打包构建与一键发布的联动

两个入口共用 `build-lib.ps1` 的 `Invoke-BuildChain`（依赖检查 → 推进 patch → Gradle → 落盘
→ 写清单），不再各自维护一套 Gradle 调用与产物命名：

| 入口 | 变体 | 产出 |
| --- | --- | --- |
| `scripts\安卓构建打包.bat` | debug | APK |
| `scripts\安卓构建打包.bat -Variant release` | release | 签名 APK + AAB |
| `scripts\一键发布.bat` | release | 构建（APK + AAB）→ 验签 → 发布 |
| `scripts\一键发布.bat -SkipBuild` | release | 只验签 → 发布 `build-info.json` 登记的那套 |

`build-info.json` 记录 `variant / versionName / buildNumber / gradleTasks / commit / dirty`。
`-SkipBuild` 以这份清单为准：变体不是 release、或登记的产物已被删除，直接报错；构建时工作区有
未提交改动、或记录的提交与当前 `HEAD` 不一致，只提示不阻断（本地验证时工作区常常是脏的）。

## 6 边界与注意

- 不改动核心业务代码；Gradle 侧只改 `layout.buildDirectory` 与两处缓存/工作目录属性，构建逻辑不变。
- 所有产物路径由项目根相对推导，未引入新的硬编码绝对路径；工具链定位仍沿用 `build-lib.ps1` 既有逻辑。
- `release/` 是纯运行产物目录，不要手工存放需长期保留的文件，也不要提交到版本库；
  `verify-output/`（验证采样证据）不在 `release/` 内，清理脚本也不会删它。
- 直接由 IDE 触发的 Gradle 构建同样写入 `release/.build`（属性来自 `gradle.properties`），
  但不会更新顶层交付物；需要安装或发布前，请先运行上面的构建入口。
- 首次改用新布局时，历史残留的 `app/build`、`.gradle`、`.kotlin`、`.scannerwork` 不会被自动迁移，
  执行一次 `scripts\清理构建产物.bat` 即可清干净。

## 7 console（Tauri / Rust）侧：工具链归属与产物位置

Android 侧的原则是「工具全局、产物收口、整目录可删」。console 侧此前违反了这一条，已按同一原则整改。

| 类别 | 归属 | 位置 |
| --- | --- | --- |
| JDK 17 / Android SDK / Gradle 发行版 | 全局公共目录 | `E:\Android\jdk17`、`E:\Android\sdk`、`E:\Android\gradle-8.9` |
| Gradle 依赖缓存 | 全局共用（多项目共享） | `GRADLE_USER_HOME=D:\UserData\Data_Gradle` |
| Gradle 项目缓存 / Kotlin 会话缓存 | 项目内可删产物 | `release/.build/gradle`、`release/.build/kotlin` |
| Rust 工具链（rustup/cargo） | 全局公共目录 | `~/.rustup`、`~/.cargo` |
| Rust `target`（编译产物） | 公共构建缓存盘，按项目分目录 | `D:\UserData\Data_build\quietsentry-console\target` |
| 前端依赖 | 项目内（npm 要求，无法共享） | `console/node_modules` |
| 前端构建产物 | 项目内可删产物 | `console/dist`、`console/dist-exe` |

### 7.1 target 目录外置

`console/.cargo/config.toml` 与 `console/src-tauri/.cargo/config.toml` 各放一份同名配置，
`[build] target-dir` 指向公共缓存盘。

两份必须同时存在：cargo 只从**当前工作目录**向上查找 `.cargo/config.toml`，不看
`--manifest-path` 所在目录。`npm run tauri *` 的工作目录是 `console/`，
`cd src-tauri && cargo *` 的工作目录是 `console/src-tauri/`，两条路径各需要一份。

不要用符号链接把 target 搬到别的盘：此前 `src-tauri/target` 曾是指向 `C:\Temp\qs-target2`
的软链接，目标目录被删后链接悬空（且 MSYS 风格路径 `/c/Temp/...` 原生工具无法解析），
下一次 `cargo build` 直接失败。配置项由 cargo 自己解析，不存在这个问题。

相关脚本不再硬编码产物路径：`console/scripts/build-signed.ps1` 改为向
`cargo metadata` 查询 `target_directory`，配置换盘后无需改脚本。

### 7.2 已清理的历史残留

| 目录 | 大小 | 性质 | 处置 |
| --- | --- | --- | --- |
| `console/.cargo-home` | 901 MB | 本地 `CARGO_HOME` 覆盖产生的 registry 缓存，与全局 `~/.cargo` 重复 | 删除，回归全局缓存 |
| `console/.winsdk` | 861 MB | 非 MSVC（gnu）目标编译时 `windows` crate 拉取的 `microsoft.windows.sdk.cpp` NuGet 包 | 删除；默认工具链已为 msvc |
| `console/.toolchain` | 277 MB | 名字是工具链，实际是 T06700–T06736 的任务日志、浏览器 profile、临时探针脚本 | result 文档与证据归档到 `QuietSentry-archive/console-tasks`，其余删除 |
| `verify-output/`（根） | 180 MB | 设备验证采样与旧 APK | 整体移出到 `QuietSentry-archive/verify-output-20261130` |

`cleanup-config.yaml` 原先把这三个目录写进 `preserve_roots`，等于让清理脚本把它们当资产保护，
是它们反复长回来的根因；现已移出保留清单，并改为 `cache_dirs` 规则。

### 7.3 console/package.json 的自引用依赖

原依赖 `"quiet-sentry": "file:.."` 把仓库根当成 npm 包，在 `node_modules/quiet-sentry`
下建了一个指向整个工作空间的软链接。Vite / tsc 解析依赖时会顺着它扫到仓库根，
把 Android 源码、构建缓存一并纳入扫描范围。该依赖没有任何代码引用，已删除。

## 8 PC 安装包接入构建与发布链（exe 版）

`console`（Tauri / Rust）的 exe 安装包已并入与 Android 侧同一条构建与发布链路：

| 入口 | 产出 |
| --- | --- |
| `scripts\PC构建打包.bat`（`scripts/build-pc.ps1`） | NSIS exe 安装包 + 免安装便携 exe，写入 `release/` 顶层 |
| `scripts\一键发布.bat`（`scripts/release.ps1`） | Android（APK + AAB）→ PC exe 安装包 → 验签 → GitHub Release（`-SkipPc` 跳过 PC 段） |

要点：

- 版本同源：一键发布先跑 Android 构建推进 patch，PC 构建随后读同一份根 `package.json`，
  同一批产物版本号一致；PC 单独构建时复用当前 patch，不自行推进。
- 版本以覆盖配置传入 tauri（`release/.build/pc/tauri-override.json`），不改
  `console/src-tauri/tauri.conf.json`；`version-patch` 是合法 semver（prerelease 形式）。
- 只默认产出 NSIS exe（用户要求的 exe 安装包）：MSI 的 `ProductVersion` 只接受纯数字，
  `version-patch` 会被 WiX 拒绝，不纳入默认产物。
- Authenticode 签名可选：设置 `QUIETSENTRY_CERT_THUMBPRINT` 且有 signtool 时签名并校验，
  否则跳过并提示（公开发布前必须签名）；`console/scripts/build-signed.ps1` 保留为严格签名入口。
- PC 清单 `release/pc-build-info.json`（`build-lib.ps1` 的 `Write-PcManifest`/`Read-PcManifest`）
  与 Android 的 `build-info.json` 并列，登记安装包与便携版文件名、版本、提交。
- PC 构建只向 `release/` 追加产物、不清空顶层；清空仍由 Android 构建链负责。
  一键发布 `-SkipBuild` 复用现有产物时，PC 清单齐全则直接复用，缺失才补一次 PC 构建。
- Rust `target` 仍按 7.1 外置（`cargo metadata` 动态查询），NSIS 安装包位于
  `<target>/release/bundle/nsis/*-setup.exe`，便携版为 `<target>/release/quietsentry-console.exe`。

