# T07198 DeviceServer 8443 连接泄漏与线程池耗尽修复

日期：2026-12-05
设备：Samsung SM-G9980（R5CR716VVEM / Android 15）
现场：T07154 长稳采样，thermal=2 后子码流停帧，Console 反复重连 `/api/live`，8443 出现大量 `CLOSE_WAIT`，`/api/status` 3 秒超时。

## 根因

1. `DeviceServer` 用固定 20 线程池处理所有连接。`/api/live` 长连接、状态轮询的 keep-alive 空闲连接、第三方拉流共用同一池；5 路直播（每路 1 线程）+ 若干 keep-alive 连接即可占满 20 线程，`/api/status` 只能排队到超时。
2. `handleLive` 把 `socket.soTimeout` 设为 0（长连接不能靠读超时结束）。热降载时子码流停止产帧，`pumpFrames` 只会在 `LanFrameHub.await` 空转，不会写帧，因此无法通过写失败发现客户端已经断开；客户端 FIN 只能停留在 `CLOSE_WAIT`，对应工作线程继续被占用。
3. 原空窗上限 15 秒，重连风暴下僵尸连接存活时间过长，进一步放大线程池耗尽。

## 修复

- `app/src/main/java/com/quietsentry/app/DeviceServer.kt`
  - 连接处理池由 `newFixedThreadPool(20)` 改为 `newCachedThreadPool()`，accept 处新增 `MAX_CLIENTS=32` 上限；超限直接关闭新连接，保住已有观看端与状态接口。
  - `pumpFrames` 增加 `socket` 参数；无新帧时调用 `isPeerClosed(socket, 50ms)`，读到 EOF/IOException 立即退出并关闭连接，不再等 15 秒。
  - `LIVE_IDLE_TICKS` 从 15 降到 5：无帧 5 秒即让观看端落到“设备未在直播”，缩短僵尸连接寿命。
- `app/src/main/java/com/quietsentry/app/SocketLiveness.kt`（新增）
  - 抽出 `isPeerClosed`：短超时读 1 字节，超时=在线，EOF/异常=断开；只用于直播空闲窗口（客户端此时不应再发业务数据）。
- `app/src/test/java/com/quietsentry/app/SocketLivenessTest.kt`（新增）
  - 覆盖“连接保持时判在线”和“对端 FIN 后判断开”两条路径。

## 验证

- `:app:compileDebugKotlin`：BUILD SUCCESSFUL（JDK 17 / Gradle 8.9，离线依赖）。
- `:app:testDebugUnitTest`：14 个测试类、91 个用例，0 失败、0 错误、0 跳过（含新增 `SocketLivenessTest` 2 例）。
- `:app:assembleRelease`：BUILD SUCCESSFUL；产物 `release/.build/app/outputs/apk/release/app-release.apk`（35,808,041 bytes）。
- 2026-12-05 14:04:08 `adb install -r` 覆盖安装成功（`dumpsys package` 的 `lastUpdateTime=2026-12-05 14:04:08`），新进程 PID 3921，8443 仅 `LISTEN`，无历史 `CLOSE_WAIT`。

### 100 次建断（thermal 0→1）

- 方式：经 `adb forward tcp:18444 tcp:8443`，串行 100 次 `curl --max-time 1.0 /api/live?quality=auto`，每次 1 秒后主动断开，制造客户端 FIN。
- 结果：100/100 返回 HTTP 200；平均 179,786 bytes/次、平均 1.008s（含超时主动断开）；结束后 `/proc/net/tcp6` 8443 仅 1 条 `LISTEN`，`CLOSE_WAIT=0`。
- `/api/status` 100 次：P50=0.050s、P95=0.088s、max=0.178s。
- 证据：`docs/evidence/t07198/data-100cycles-2026-12-05.csv`、`docs/evidence/t07198/data-status-p95-2026-12-05.csv`。

### 100 次建断（thermal=2 / throttled=true）

- 设备先持续值守升温到 `thermal=2`、`throttled=true`，再重复同样 100 次建断。
- 结果：100/100 返回 HTTP 200，累计 2,268,700 bytes，100 次均有非零响应体（热降载下首帧缓存帧仍返回）；结束后 8443 `CLOSE_WAIT=0`。
- `/api/status` 100 次：P50=0.078s、P95=0.148s、max=0.275s，全部 200。
- 证据：`docs/evidence/t07198/data-100cycles-thermal2-2026-12-05.csv`、`docs/evidence/t07198/data-status-p95-thermal2-2026-12-05.csv`。

### 令牌 401 更正

此前记录“覆盖安装后令牌轮换、返回 401”不成立。设备端 `/api/status` 读取 `x-auth-token` 头（见 `docs/03-技术方案与架构设计.md`），此前测试误用了 `Authorization: Basic`。改用 `-H 'x-auth-token: <member-token-已从文档移除>'` 后，14:04 覆盖安装后同一 token 仍返回 200；T07197/T07154 中关于“令牌轮换导致无法验收”的阻塞原因据此撤销。**安全处理**：凭据不得写入证据文件；需在设备端用 `/api/leave` 撤销该 member 授权，撤销前视同已泄露。

### 2 小时长稳

- 2026-12-05 14:19 启动 2 小时采样：30s 一次 `/api/status`，5 分钟一次 9s `/api/live?quality=auto`，每 2 分钟采样 8443 `CLOSE_WAIT`，设备保持 guard。
- 14:19:15–15:08:45 的 100 个有效样本全部 200，`mode=guard, thermal=2, throttled=true`，`CLOSE_WAIT=0`；P50=209ms、P95=859ms、max=2263ms（PC 侧 MTask 更新/Console 重连叠加，未超 5s）。
- 15:09 起 ADB server 重启，`adb forward` 被清空，采样在 51.5 分钟终止（`STOP_MODE_NOT_GUARD`）；设备 App PID 3921 未重启，重建设备 forward 后 `/api/status` 立即恢复 200。另因设备仅剩约 9.4GB、录制约 124MB/min，剩余空间不足以支撑 2 小时。
- 因此 2h 连续段未完成；该轮采样（51.5 分钟被 ADB forward 清空终止）属过程稿，已清理，结论并入 `docs/11-质量与验证记录.md` §4.1，该 2h 由 T07154 跟踪。

## 验收结论

- 「thermal≥2 + 100 次建断后 8443 CLOSE_WAIT ≤5、`/api/status` P95 <200ms」：**通过**（CLOSE_WAIT=0，P95=148ms）。
- 连接泄漏根因（固定线程池 + 无帧时无法发现 FIN）已被可伸缩池 + 50ms FIN 探测覆盖，100 次热降载建断未复现。
- 2 小时连续长稳：**未完成**，阻塞于 ADB server 重启清空 forward 与设备剩余存储不足；转由 T07154 跟踪，不在本单重复。

## 证据文件

- 本文：`docs/evidence/t07198/report-connection-leak-2026-12-05.md`
- 建断与 P95：`docs/evidence/t07198/data-100cycles-2026-12-05.csv`、`docs/evidence/t07198/data-status-p95-2026-12-05.csv`、`docs/evidence/t07198/data-100cycles-thermal2-2026-12-05.csv`、`docs/evidence/t07198/data-status-p95-thermal2-2026-12-05.csv`
- 2h 长稳：结论见 `docs/11-质量与验证记录.md` §4.1（过程采样已清理）
- 单测报告：`release/.build/app/test-results/testDebugUnitTest/`（14 个 XML）
- release APK：`release/.build/app/outputs/apk/release/app-release.apk`

## 本次回写

- 代码、单测与本文已提交：`b06f58fc7e4e295ae48399deecc347b43385dd38`。
- 本次真机验收数据、令牌更正与新证据文件随后单独提交并回写 git 关联。


