# T06928 accept-loop 瞬态断连回归（2026-12-07）

## 结论

`DeviceServer.acceptLoop` 的“IOException 后直接 break、端口仍 LISTEN 但服务假死”问题已修复。真机在值守中连续制造 200 次带 RST 的瞬态连接后，`/api/info` 仍返回 200、进程 PID 不变、模式仍为 `guard`；Wi-Fi 断开/重连 3/3 的既有验收也全部恢复 200/`mode=guard`。本任务可判定通过。

## 修复

- 代码：`app/src/main/java/com/quietsentry/app/DeviceServer.kt` 第 208–220 行。
- 行为：`IOException` 仅在 `!running || socket.isClosed` 时退出；其余记录 `accept failed, retry`，退避 `ACCEPT_RETRY_DELAY_MS = 200L` 后继续 `accept()`。
- 提交：`969eb15 perf(server): 连接复用与请求路径优化`（2026-12-02），其中包含 accept 瞬时 IO 异常退避重试。
- 构建：真机 `0.1.0-20261203.2`（versionCode 83），包含该提交。

## 验证一：200 次 RST 瞬态连接

- 设备：Samsung SM-G9980（`R5CR716VVEM`，Android 15），值守中，应用 PID 25239。
- 链路：`adb forward tcp:18080 tcp:8080`，PC 直接连接设备 HTTP 端口。
- 方法：循环 200 次建立 TCP 连接，设置 `SO_LINGER=0` 后立即关闭，向服务端发送 RST；随后连续请求 `/api/info` 10 次。
- 结果：200/200 连接完成，0 次连接失败；`/api/info` 前后均 200，PID 25239 不变，`mode=guard`；10 次 `/api/info` 延迟 17.3–28.5ms。
- 数据：`docs/evidence/t06928/data-accept-loop-rst-2026-12-07.json`。

## 验证二：Wi-Fi 断开/重连 3/3

- 来源：`docs/evidence/t07154/report-wifi-reconnect-2026-12-05.md`；设备同一台，App `0.1.0-20261203.2`（vc83）。
- 每轮 `svc wifi disable` → 20s → `svc wifi enable`，PC 通过 mDNS 访问 `https://<ip>:8443/api/status`。
- 结果：3/3 轮恢复 HTTP 200、`mode=guard`，恢复耗时 19.7s / 25.0s / 19.8s；期间 PID 27713 始终不变，未崩溃、未重启。
- 数据：`docs/evidence/t07154/data-wifi-cycles-2026-12-05.csv`、`log-wifi-cycle1/2-2026-12-05.log`。

## 说明

- 原 `perf/tools/verify_changes.py` 依赖 `perf/.secrets/token.txt`，该令牌在当前安装上已返回 401；本轮改用不依赖令牌的 `/api/info` 做 accept-loop 回归，并叠加 T07154 的 Wi-Fi 3/3 真实换网验证。两条链路都要求 accept 循环持续存活，覆盖了本次修复的关键路径。
- 未复现 5h26m 后的三星 Freecess 冻结；该部分是 OS 私有冻结机制，应用侧只能保证解冻后 accept 循环不退出。本次验证不宣称消除系统冻结。
