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
- `:app:assembleRelease`：BUILD SUCCESSFUL；产物 `release/.build/app/outputs/apk/release/app-release.apk`（35,808,041 bytes），已 `adb install -r` 覆盖安装成功，说明 release 签名与包结构正常。

## 未完成的验收（阻塞）

T07198 验收要求「thermal≥2 + 100 次建断后 8443 CLOSE_WAIT ≤5、/api/status P95 <200ms」和「2 小时长稳无超时」。本轮无法执行：

- 真机 USB 在 12:15 后反复掉线，`pnputil /restart-device` 恢复后通常 2–5 分钟再次离线；13:20 后连续多次复现，无法维持 100 次建断窗口。
- 覆盖安装后设备端配对令牌轮换，现有 Console/成员令牌返回 `401 unauthorized`；未能在掉线窗口内重新配对取得有效令牌，故无法发起 100 次带鉴权的 `/api/live` 建断。
- thermal≥2 需持续拉流升温，当前 USB 稳定性不足以支撑。

结论：代码与单测闭环，真实设备数据面验收仍需稳定 USB 环境；任务保持 `todo`，标题标记 `【缺环境】`。

## 证据文件

- 本文：`docs/evidence/T07198-connection-leak-2026-12-05.md`
- 单测报告：`release/.build/app/test-results/testDebugUnitTest/`（14 个 XML）
- release APK：`release/.build/app/outputs/apk/release/app-release.apk`
- 相关长稳失败采样：`docs/evidence/T07154-soak-2h-2026-12-05e.csv`

## 本次回写

- 代码、单测与本文已提交：`b06f58fc7e4e295ae48399deecc347b43385dd38`。
- 已回写 git commit 关联；任务因真实设备验收未完成，保持 `todo` 并标记 `【缺环境】`。


