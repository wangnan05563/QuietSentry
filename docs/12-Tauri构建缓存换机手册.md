# Tauri/NSIS 构建缓存换机恢复手册

本文记录 Windows 上 Tauri NSIS 打包缓存的目录、版本、镜像下载与校验流程。适用于换机、清理 `%LOCALAPPDATA%`、Tauri 升级 `tauri-bundler` 或 NSIS 插件版本后首次打包失败。

## 1 缓存位置与当前基线

Tauri 的 Windows 打包缓存位于：

```text
%LOCALAPPDATA%\tauri\
├─ NSIS\                     # 运行期合并后的 NSIS 目录（makensis.exe 在这里）
├─ nsis-3.13\                # NSIS 3.13 原始解压目录
└─ NSIS-plugins\
   └─ nsis_tauri_utils-0.6.1\
```

当前验证基线（2026-12-03）：

| 项 | 值 |
| --- | --- |
| NSIS | 3.13 |
| nsis_tauri_utils | 0.6.1 |
| `%LOCALAPPDATA%\tauri\NSIS\Bin\makensis.exe` SHA-256 | `42850802704ECB11163F7E0329D35EE54BD288953200D4966E226D572848CFC5` |
| 构建入口 | `scripts/build-pc.ps1` / `console` 下 `npx tauri build --bundles nsis` |

## 2 故障特征

首次打包或换机后出现以下情况，通常是缓存未命中且 GitHub 直连超时：

- Tauri 日志停在 `Downloading NSIS`、`Downloading nsis_tauri_utils`；
- 报 `failed to download`、`timed out`、`connection closed`；
- `%LOCALAPPDATA%\tauri\NSIS\Bin\makensis.exe` 不存在或大小为 0；
- `npx tauri build` 在 `Running makensis` 之前失败。

## 3 恢复步骤

1. **保留原始报错 URL 和哈希**：Tauri 报错或详细日志里会给出本次需要的下载地址及 SHA-256。不要凭记忆猜版本。
2. **用镜像下载**：在当前网络直连 GitHub 超时时，把原始 URL 前加 `https://ghfast.top/`：
   ```text
   原始：https://github.com/<owner>/<repo>/releases/download/<tag>/<file>
   镜像：https://ghfast.top/https://github.com/<owner>/<repo>/releases/download/<tag>/<file>
   ```
   也可以用 `curl.exe -L --fail --retry 5` 下载；失败时保留 `.part` 继续重试。
3. **校验 SHA-256**：下载完成后必须核对报错/发布页给出的 SHA-256：
   ```powershell
   (Get-FileHash -Algorithm SHA256 -LiteralPath .\下载文件.zip).Hash
   ```
   不一致就删除重下，不能跳过校验。
4. **解压到对应目录**：
   - NSIS 主包解压到 `%LOCALAPPDATA%\tauri\nsis-<版本>`；
   - 插件包解压到 `%LOCALAPPDATA%\tauri\NSIS-plugins\nsis_tauri_utils-<版本>`；
   - 保留 Tauri 期望的目录层级，不要手工改名 `Bin`、`Plugins`、`Stubs`。
5. **让 Tauri 重建合并目录**：删除损坏的 `%LOCALAPPDATA%\tauri\NSIS` 合并目录，再执行一次：
   ```powershell
   cd D:\code\otherProjects\QuietSentry
   .\scripts\build-pc.ps1 -SkipPortable
   ```
   Tauri 会把 `nsis-<版本>` 复制/合并为 `NSIS` 并调用 `makensis`。
6. **验收**：
   - 日志出现 `Running makensis to produce ...-setup.exe`；
   - `release\QuietSentry-Console-<版本>-x64-setup.exe` 生成；
   - `scripts/build-pc.ps1` 输出 Authenticode 签名结果（若配置了证书）。

## 4 换机最短路径

1. 安装 Node.js、Rust、Windows SDK（signtool）、WebView2；
2. 克隆仓库并执行 `npm ci`；
3. 按第 2、3 步准备 NSIS 缓存；
4. 执行 `scripts\build-pc.ps1 -SkipPortable`；
5. 若签名失败，先运行 `scripts\签名环境配置.bat` 配置证书指纹与 signtool。

## 5 注意事项

- 不要提交 `%LOCALAPPDATA%\tauri` 或 `release\` 下的二进制缓存；仓库只保留构建脚本和版本元数据。
- 升级 Tauri 后版本号会变化，旧缓存可能不被复用；以新报错中的 URL/哈希为准重新准备。
- 镜像只解决下载可达性，不能替代 SHA-256 校验。
- `console/.cargo/config.toml` 可能把 target 外置到其他盘；清理缓存时不要误删 `target` 或 `release` 产物。
