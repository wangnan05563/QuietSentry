# T09042 实时链路指标真机采集（部分证据，仍为未验证）2026-12-20

关联需求：NFR-PCM-01（2 s 节奏采集，实时展示成功率、RTT P50/P95、抖动、码率与心跳年龄）。

## 结论（先写判定）

- 本轮在 **真实 Android 真机 + 局域网 Wi-Fi** 上完成了 2 s 节拍 `/api/info` 探测并用生产模块 `console/src/monitor/linkMetrics.ts`（`createLinkMetricsTracker` / `summarizeLinkSamples`）统计，但 **两次尝试均被设备侧电源/后台策略中断，未能跑满 30 分钟**：
  - 第 1 次：约 306 s 时设备 ROM 强制停止应用（`app not allow running background` → `Force stopping com.quietsentry.app`，crash buffer 为空，非应用崩溃），此前 158 个采样全部成功。
  - 第 2 次：设置 `svc power stayon true` 并重启应用；**0–990 s 共 495 个采样、493 成功 / 2 超时（99.6%）**；990 s 起手机 Wi-Fi 进入休眠，后续全部超时，`adb connect` 亦失败（整机离线）。
- 因 30 分钟窗口未跑满，T09042 **保持 `done + verified=false`**，不伪造通过；本节作为环境受限下的真实部分证据登记。

## 测试环境

- 真机：`A4091`，Android 9，`com.quietsentry.app` 版本 `0.1.0-20261214.1`（dumpsys），节点身份 `E2:8C:A7:1B:0E:D6:6A:44`，TLS 指纹 `DF:FB:B8:B5:73:08:79:04`；HTTP 8080 / HTTPS 8443（应用启动后自动监听）。
- 宿主：`DESKTOP-G10O4NL`（Windows，8 逻辑核），测试期间宿主 CPU 负载 79–94%（有其他负载）。
- 探针：Node v22 打包 `linkMetrics.ts` → `createLinkMetricsTracker()`，每 2 s `fetch("http://192.168.50.17:8080/api/info", {signal: AbortSignal.timeout(1500)})`，RTT 取 `performance.now()` 包住请求+JSON 解析；`heartbeatAt` 取设备返回的 `serverTime`（设备时钟比宿主快约 4 s，`heartbeatAgeMs` 按 `max(0, now - heartbeatAt)` 计算恒为 0）。
- 原始数据：`lan-device-2s-probe-partial.csv`（全部 715 行，含中断后的超时段）、`lan-device-2s-probe-partial.log`（每 60 s 窗口滚动统计）。

## 第 2 次尝试活跃阶段实测（0–990 s，495 个采样）

| 指标 | 实测 | 说明 |
| --- | --- | --- |
| 采样数 | 495（成功 493 / 超时 2，成功率 **99.6%**） | 超时发生在 62.7 s、503.3 s（各 1 次，1.5 s 超时阈值） |
| RTT P50 | **246.6 ms** | 手机 Wi-Fi 省电模式下波动大（窗口统计在 90–650 ms 间起伏） |
| RTT P95 / P99 / Max | **739.2 / 1212.5 / 1395.0 ms** | |
| RTT Min / Avg | 65.1 / 308.7 ms | |
| 抖动（相邻 RTT 平均绝对差） | **134.5 ms** | |
| 节拍（相邻采样起点差） | P50 **2000 ms**、P95 2224 ms、P99 2442 ms；343/494 落在 1900–2100 ms | 宿主高负载下 Node 定时器抖动；单次超时（1.5 s）后出现补点 |

- 可见 `linkMetrics` 在真实链路样本下可正常给出成功率/RTT 分位/抖动；真实 Wi-Fi 链路 RTT 显著高于回环（60–1400 ms），心跳年龄受设备与宿主时钟偏差影响（设备快 ~4 s）。

## 仍存在的验证缺口

1. 30 分钟连续窗口未闭合：设备屏幕超时/Wi-Fi 休眠策略无法通过 shell 覆盖（`settings put system screen_off_timeout` → `Permission denied`），`svc power stayon true` 未能阻止约 16.5 min 后的整机网络休眠。
2. 字节率/码率字段（`bitrateKbps`、`currentBitrateKbps`/`avgBitrateKbps`）未采集：本探测只调用免令牌的 `/api/info`（无码率字段），码率采样需配对令牌后调用 `/api/status` 或 `/api/live`，本轮未做配对。
3. 未在 Tauri 窗口的真实「连接监视」页面中观察 2 s 轮询与指标面板显示（`linkMetrics` 在 `diagnostics.ts` 已接线，但本轮是脚本级真机采集）。

## 复验步骤（具备条件时）

1. 真机保持常亮/充电（或使用不受后台策略限制的设备），启动 `com.quietsentry.app` 并确认 `http://<phone>:8080/api/info` 返回 200。
2. 用同一探针脚本或将 `QS_LINK_MS=1800000` 跑满 30 分钟；如需码率指标，先配对取得令牌并探测 `/api/status`。
3. 校验 `summarizeAll()` 输出 sampleCount≈900、successRate、RTT P50/P95、jitter、bitrate 字段后回填本任务转 verified。