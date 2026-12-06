# T07048 Console 接入 USB/MJPEG 真机监控链路

- 日期：2026-12-04
- 真机：SM-G9980（R5CR716VVEM），Android 15，USB + `adb forward tcp:18444 tcp:8443`
- App：`0.1.0-20261203.2`
- 上游：T07025（USB 全链路联调，遗留“Console 仍是本地 mock”）
- 证据：`docs/evidence/t07048/data-console-real-device-2026-12-04.txt`、`docs/evidence/t07048/img-console-monitor-real-2026-12-04.png`、`docs/evidence/t07048/img-console-device-list-2026-12-04.png`

## 结论

Console 已从本地 mock 切到真实 USB/HTTPS 链路：手动输入 `host:port` 即可通过 Rust core 完成 `/api/info` → ECDH `/api/pair` → `/api/status` → `/api/snapshot`，画面是真机 JPEG，状态来自真机 `/api/status`，token 只落 Windows Credential Manager。

## 本轮改动

**Android（`DeviceServer.kt`）**

`/api/status` 增加 `stoppedReason`，取 `GuardRuntime.stoppedReason.name.lowercase()`，可返回 `none / heat / heat_stop / low_battery / low_battery_stop / time_limit`。此前热保护停止只让 `mode` 变 `idle`，观看端无法区分“人为待机”和“被动停机”。

**Console Rust（新增 `real_device.rs`）**

- P-256 生成本机配对身份，持久化到 Credential Manager `console-pair-identity`；
- 用 Windows 自带 `curl.exe`（`--insecure`，因为设备是自签证书）访问 `/api/info`、`/api/pair`、`/api/status`、`/api/snapshot`、`/api/events`；
- token 写入 `QuietSentry/device/real-<host>-<port>`，命令 `real_device_info / pair / status / frame / events / remove`；
- 指纹核对同时接受 `tlsFingerprint` 与设备 id：Android 配对页把 `75:D0:4D:8F:4F:D2:61:D7` 标为“设备指纹”，而证书短指纹是 `E1:07:73:99:BB:AE:51:28`，只认后者会让照抄页面的用户永远配不上；保存的仍是证书指纹。

**Console UI**

- `AddDeviceDialog` 的 `onPaired` 改为异步并携带配对码，Tauri 下走真实 `realDevicePair`；
- 真实设备每 1.5s 拉一轮 `real_device_frame`，更新 `previewDataUrl / deviceMode / stoppedReason / thermal / battery`；
- `CameraCard` 用 `<img>` 渲染真机 JPEG，标注“真机实时 / 缓存帧”与停止原因；
- 真机列表持久化到 `localStorage`（只存地址、名称、指纹、角色，不存 token），重启后不丢设备；
- 监控页四路按“真机优先”占位，避免真机排在第 5 个而不可见。

## 两个语义修正

**`frameCached` 不等于画面新鲜。** 它只表示 `LanFrameHub` 里有帧。热停止后 `mode=idle`、`frameCached=true`，旧逻辑会判成“实时”。现改为真机是否实时由 `mode === "guard"` + `stoppedReason === "none"` 决定，`frameCached` 只作为附加信息。

**设备在线不等于正在值守。** 真机配对成功后 `mode` 可能是 `idle`，代表 App 在线但未开值守。这类设备状态应为“在线”，画面标“缓存帧”并提示未值守，而不是判成离线。

## 实测

| 项 | 结果 |
| --- | --- |
| `/api/info` | `appVersion=0.1.0-20261203.2`，`tlsFingerprint=E1:07:73:99:BB:AE:51:28` |
| `/api/pair` | Console UI 手动配对成功，角色 Member，设备端 3/5 授权 |
| `/api/status` 正常 | `mode=idle`、`thermal=2`、`stoppedReason=none`、`frameCached=false` |
| `/api/status` 热停止 | `mode=idle`、`thermal=3`、`stoppedReason=heat_stop`、`frameCached=true` |
| `/api/snapshot` | guard 下 6738 B / 6760 B 合法 JPEG；idle 无帧返回 `{"error":"no_snapshot"}` |
| 无 token | `{"error":"unauthorized"}` |
| UI 监控页 | SM-G9980 首位，“缓存帧 / 在线 / 设备已停止采集：热保护停止” |
| UI 设备页 | `SM-G9980 127.0.0.1:18444`，成员，HTTPS + pin，3/5 |

## 过程中修掉的坑

**debug APK 装不上**：`INSTALL_FAILED_UPDATE_INCOMPATIBLE`。debug 变体不带 `signingConfig`，用 debug key 签名，与设备上的 `release.jks` 不一致。用 `apksigner` 以 `release.jks` 重签后再装。

**配对成功但响应体为空**：`/api/pair返回非预期 JSON：EOF while parsing a value`，同时设备端授权数已 +1。根因是 Rust 用 `curl --data-binary @-` 从 stdin 喂 body，curl 改用 `Transfer-Encoding: chunked`；Android `Request.parse` 只按 `Content-Length` 读 body，读不到就回 400，而配对码已被消费。改为把 JSON 作为参数直接传给 curl，恢复 `Content-Length`。

## 验收方式说明

UI 验收通过 WebView2 的 `--remote-debugging-port` 驱动真实 Tauri 窗口点击完成。该参数只在验收时临时加进 `tauri.conf.json`，验收后已回退，未入库：这是本地调试端口，不该存在于默认配置里。

## 未覆盖

- 长稳（>2h）、反复拔插重连、事件增量对账；
- Console 是每 1.5s 串行拉 `/api/snapshot`，不是真 MJPEG 流，多路真机时会互相排队；
- USB 拔掉后 `adb forward` 失效，Console 显示离线属预期，未做自动重建。
