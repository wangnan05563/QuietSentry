# T08607 Console 事件详情接入真实片段播放（2026-12-08）

## 结论

Console 事件详情已从「演示进度条」替换为真实 MP4 播放，真机事件 186/206/207 均完成窗口内实测：main/prev 下载、前片尾部截取、跨片续播、合并时间轴拖动、暂停/继续、缓存清理均可用。同时修正了前片/主片段时长口径：不再把设备完整 30 秒分片误报成清单里的固定 12 秒，也不再把没有 prev 的事件伪装成「前片 5 秒」。

## 环境

- 真机：Samsung SM-G9980，Android 15（API 35），App `0.1.0-20261203.2`
- 地址：`192.168.1.239`，HTTP `8080`，HTTPS `8443`
- Console：`0.1.0-20261203.2`，Windows，Tauri 2 + React + Rust core
- 测试/发布安装：`C:\PYFIX_~4\qs-t08607`；干净发布包 commit `89371c7`，`dirty=false`。

## 实现

1. **Rust 侧真实下载，页面不接触配对令牌**
   - `console/src-tauri/src/real_device.rs`：新增 `real_device_clip` / `real_device_clip_cleanup`。
   - 使用 Windows Credential Manager 中已保存的配对令牌，通过 `curl` 下载 `/api/clip?id=&part=main|prev` 到 `%TEMP%/quietsentry-clips/`；校验文件至少 1024 字节且 offset 4..8 为 `ftyp`，返回普通绝对路径、字节数、Content-Type。
   - cleanup 只删除缓存根目录内、且由本次详情创建的路径。
   - `Cargo.toml` 启用 `protocol-asset`；`tauri.conf.json` CSP 增加 `media-src asset: http://asset.localhost`，scope 限定 `$TEMP/quietsentry-clips/**`。
   - `console/src/realDeviceClip.ts`：前端只调用 Tauri command，再用 `convertFileSrc` 生成 asset URL。

2. **真实 `<video>` 播放器**
   - `console/src/RealClipPlayer.tsx`：同时加载 prev（仅 `prevSeconds>0` 时）与 main；main 失败直接报错，prev 失败允许主片段继续并显示「前片不可用，仅播放主片段」。
   - 合并时间轴：prev 局部时间 + main 局部时间；拖动进度条使用 `seekOnClipTimeline` 找到目标片段并 seek；跨片时自动切换 `<video>` 并在 metadata 后 seek 到 0。
   - 关闭/卸载时调用 cleanup；加载期间关闭会取消并清理已完成文件。

3. **修正片段口径（本次实测发现）**
   - Android `EventPlayerActivity` 的口径是 `PRE_ROLL_MS=5000`：事件在分片内不足 5 秒且有 prev 时，只借 prev 尾部 `5000-clipOffsetMs`；事件超过 5 秒时，main 从 `clipOffsetMs-5000` 起播。
   - `console/src/realDeviceEvents.ts` 新增 `deviceClipPlan`：`prevSeconds` 只在 `hasPrev=true && clipOffsetMs<5000` 时非 0；新增 `mainStartSeconds`。无 prev 时不再显示假的「前片 5 秒」。
   - `console/src/clipPlayer.ts` 的 `clipPartWindow`：prev 取文件尾部 N 秒；main 从 `mainStartSeconds` 起播，并按实际可播长度计时。
   - `App.tsx`：真机事件 main 默认 30 秒，metadata 到达后用实际可播时长回写清单；片段清单不再列 0 秒 prev。

4. **旧真机事件不再被增量轮询丢弃**
   - `console/src/realDeviceEvents.ts`：`mergeRealDeviceEvents` 保留当前设备所有 real 事件，按 `remoteId` 用本轮 incoming 更新；旧事件不会因 2 分钟回看窗口外而消失。
   - 新增回归用例「lookback 只返回近期事件时仍保留旧 real 事件」。

## 验证

### 自动化

- `cd console && npx tsc -b`：0 错误。
- `cd console && npx vitest run`：**46 个测试文件 / 271 项全通过**（含 `clipPlayer` 6 项、`clipStore` 6 项、`realDeviceEvents` 15 项）。
- `cd console/src-tauri && cargo test --lib`：**72 passed，0 failed，2 ignored**（ignored 为真机 live 测试）。

### 真机窗口实测

- **事件 186**（设备端 `hasPrev=true`，`clipOffsetMs=2379`）：
  - 清单显示 `main + prev · 前片 2.6 秒 · 总 32.5 秒`；播放器显示 `前片 0:02.6 · 主片段 0:29.9`，拼接明细为 `事件前片 · 2.6 秒` / `事件主片段 · 29.9 秒`。
  - 点击播放后从 prev 尾部开始，2.6 秒处自动切到 main，进度继续增长；拖动到 10 秒后 UI 显示 `0:11.2 / 0:32.5`，证明合并时间轴 seek 生效。
  - 截图：`event-186-real-player-2026-12-08.png`、`event-186-segments-2026-12-08.png`。
- **事件 206**（`hasPrev=false`，`clipOffsetMs=15254`）：
  - 清单显示 `main · 无前片 · 总 19.7 秒`；播放器显示 `主片段 0:19.7`，并明确提示「事件在分片内已超过 5 秒，主片段从第 10.3 秒（事件前 5 秒）起播」。
  - 点击播放 2.2 秒后进度为 2.3 秒，证明视频从 10.3 秒源位置起播，而不是从 0 秒播整段 30 秒。
  - 截图：`event-206-main-only-2026-12-08.png`。
- **事件 207**（`hasPrev=false`，`clipOffsetMs=4737`）：
  - 清单显示 `main · 无前片 · 总 30 秒`，播放器只加载 main，未伪造 prev；提示「设备未提供可用的前片，主片段从头播放，事件前 5 秒不完整」。
- **缓存清理**：打开事件 207 后在缓存目录出现新的 `event-207-main-*.mp4` 与 `.headers`，关闭详情后两个文件均消失；目录里剩余的是此前被强杀测试实例遗留的旧文件，已手工清理。

### 干净发布包

- 从提交 `89371c7`、干净工作树重新构建并签名：`release\QuietSentry-Console-0.1.0-20261203.2-x64-setup.exe`，SHA256 `39F8CD3CC47314A0B0BAFEF72F1F4A4A3084966C9B5516BED34891FA05BB6C5F`；`pc-build-info.json` 为 `dirty=false`、`commit=89371c7`。
- 静默安装退出码 `0`，启动成功；打开事件 186 后显示 `前片 0:02.6 · 主片段 0:29.9`、清单 `总 32.5 秒`，点击播放 3.4 秒后进度 `4.4 秒`，与测试构建一致。
- 说明：上文截图取自同一代码的测试构建；干净包安装后重新复验了事件 186 的加载与播放，未另存截图。

## 判定

- T08607 的实现、自动化验证和真机窗口实测已完成，满足 `done + verified=true` 条件。
- 仍需归并回 T08569；T08569 的模型/全量 P0 验收缺口不由本单承担。

## 证据文件

- `event-186-real-player-2026-12-08.png`：事件 186 真实视频、播放按钮、`0:11.2 / 0:32.5`、清单 2.6+32.5。
- `event-186-segments-2026-12-08.png`：事件 186 片段明细（前片 2.6 秒、主片段 29.9 秒、26.4 MB）。
- `event-206-main-only-2026-12-08.png`：事件 206 无前片、总 19.7 秒、主片段从第 10.3 秒起播。
