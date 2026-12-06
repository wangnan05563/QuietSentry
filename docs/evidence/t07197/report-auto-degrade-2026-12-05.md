# T07197 真机三路并发与 quality=auto 复验

日期：2026-12-05
来源：T07155（Console 改为 MJPEG 拉流）
设备：Samsung SM-G9980（R5CR716VVEM / Android 15），本机仅 1 台物理真机。

## 结论

- **`quality=auto` 单机正常场景已复验通过**：2026-12-05 12:01 左右经 USB forward（`tcp:18444 -> 8443`）请求 `/api/live?quality=auto` 8 秒，收到 1,576,472 bytes、80 个 JPEG SOI / 80 个 boundary，实测 **10 fps**；同时 `/api/status` 为 `mode=guard, thermal=0, throttled=false, live=true, watching=1`。
- **热降载（thermal≥2）下的 auto 复验已在 14:05 完成，但结论不通过**：`/api/live?quality=auto` 请求 12 秒只收到 1 张缓存 JPEG（22,687 bytes），连接在 5.84 秒由设备端 `LIVE_IDLE_TICKS=5` 关闭；根因是 `CaptureService.handleAnalysisFrame` 在 `throttled` 分支不调用 `LanFrameHub.publish`，没有实时帧可供 auto 降级。详见下方「thermal=2 复验」。
- **三路真机并发未执行**：本机只有 1 台物理真机（另有模拟器，不能替代 CameraX 真机码流），无法构造 3 台同时在线 10 分钟的验收场景。

## 影响范围

- T07155 的「三路并发各设备 fps 不低于设定值、UI 不卡顿」验收缺口仍在。
- T07155 的「thermal≥2 下 auto 持续出帧」验收缺口仍在。
- 单机 auto 正常路径无问题，Console 卡片可显示 `真机实时 · MJPEG` 与 9.5–10 fps。

## 验证证据

- `/api/live?quality=auto` 8 秒：1,576,472 bytes，JPEG SOI 80，boundary 80，10 fps。
- UI 截图：`docs/evidence/t07155/img-console-live-2026-12-05.png`（`真机实时 · MJPEG`、`9.5 fps`、`实时流 · 11:59:33`）。
- 状态：`docs/evidence/t07155/report-console-real-device-2026-12-05.md` 的「USB 数据面复验」。
- 长稳失败采样：该轮（USB 掉线，360s 终止）属过程稿，已清理；结论见 `docs/11-质量与验证记录.md` §4.1。

## thermal=2 复验（14:05）

- 设备：14:04 已覆盖安装 T07198 修复版 release（`lastUpdateTime=2026-12-05 14:04:08`），14:05 启动值守；`/api/status` 为 `mode=guard, thermal=2, throttled=true, frameCached=true, bitrateKbps≈1802`。
- `/api/live?quality=auto` 12 秒：1 张 JPEG（22,687 bytes），5.84 秒由设备端关闭，`live=false`。
- 代码级根因：`app/src/main/java/com/quietsentry/app/CaptureService.kt::handleAnalysisFrame` 只有 `!throttled` 分支调用 `LanFrameHub.publish(image)`；`thermal≥2` 时整段实时帧发布被跳过，auto 只能发首帧缓存。`DeviceServer` 的 auto 主/子码流降级逻辑未触发，因为输入帧为零。
- Console UI 证据：`docs/evidence/t07155/img-console-thermal2-2026-12-05.png`（SM-G9980 在线、`快照兜底` 徽标）。
- 这是 PRD FR-13「降载关闭实时推流」与本单「auto 降级后仍持续出帧」的口径冲突，需要产品裁决：接受快照兜底，或允许 throttled 下低频低分辨率出帧（建议 1 fps）。

## 未完成验收（阻塞）

- 需要 3 台 Android 8+ 真机，安装同版本 QuietSentry，全部 USB 接入同一台 Windows Console；三路同时拉流至少 10 分钟，记录每台 fps、CPU/内存/句柄、断流次数与 UI 卡顿。
- 需要稳定 USB 链路；当前真机 USB 曾每 2–5 分钟掉线，14 点重新插回后已恢复，本轮 thermal=2 建断已跑通。
- 令牌 401 已更正：`/api/status` 只认 `x-auth-token`，14:04 覆盖安装后旧 token 仍有效；此前“令牌轮换”的阻塞原因撤销。

## 下一步建议（已建派生单）

- 三路并发与 thermal≥2 auto 复验继续由本单跟踪；等实验室凑齐 3 台真机、USB 稳定后执行，不另建重复单。
- T07154 的 2 小时长稳与物理拔插仍由 T07154 跟踪。
