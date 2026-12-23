# T09028 连接监控异常链路真机联调报告（2026-12-24）

> 任务：T09028 连接监控异常链路真机联调（真机 ↔ Console）
> 环境：Windows 10/11；Console 生产构建（`npx tauri build --no-bundle`，内嵌前端）；真机 SM-G9980（序列号 `R5CR716VVEM`，Android，`com.quietsentry.app` 0.1.0-20261214.1）；链路 `adb forward tcp:18444 tcp:8443`（USB）+ Tailscale 双向 TCP relay（PC↔PC）。
> 数据：`docs/evidence/t09028/data/`（CDP 从运行中 Console 采样的 `connection_monitor_list / samples / logs / stats` 原始快照，时间戳为毫秒）。

## 1 本轮修复的两个 Console 缺陷（联调前置）

| # | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 扫码/手动配对（携带安卓 `/api/info.tlsFingerprint` = 8 字节短指纹）被拒：Console 的 `normalize_pin_fingerprint` 要求 64 位十六进制 | T09036 收紧 pin 校验后，与安卓 `CryptoBox.fingerprint`（SHA-256(SPKI) 前 8 字节，显示为 `65:D8:8B:38:E5:B8:F9:FC`）口径不一致 | `console/src-tauri/src/real_device.rs`：`pair_impl` 在 `normalize_pin_fingerprint` 失败时，用 rustls 对 `host:port` 做一次真实 TLS 握手捕获叶子证书（`BootstrapCertCapture`），按 DER 解析 SPKI、算全量 32 字节冒号 hex，核对设备自报短指纹前 16 hex 一致后以全量指纹做 pin（`resolve_full_pin`）；新增 4 个单测（rcgen 自签证书） |
| 2 | 配对成功但后续接口调不通：`curl --pinnedpubkey` 单独使用时 Windows schannel 报 `SEC_E_UNTRUSTED_ROOT`（设备证书为自签） | `apply_pin` 只附加 `--pinnedpubkey`，未关闭 CA 链校验；自签证书链校验先于 pin 失败 | `apply_pin` 改为 `--insecure` + `--pinnedpubkey` 组合（`--insecure` 只关 CA 链，信任仍由 pin 承担；`pc_camera_server::tests::node_api_contract_end_to_end` 已断言错误 pin 时无 HTTP 响应） |

修复后重建并重启 Console，配对与后续 `/api/status`、`/api/events` 全部成功。

## 2 实测链路与数据

### 2.1 配对（短指纹补全 + 全量 pin 落库）

- 请求：`real_device_pair {host:"127.0.0.1", port:18444, fingerprint:"65:D8:8B:38:E5:B8:F9:FC", code:<6 位配对码>}`
- 返回：`credentialId=real-127.0.0.1-18444`，`deviceId=73:CF:3F:5E:F4:97:B0:90`，`name/model=SM-G9980`，`appVersion=0.1.0-20261214.1`，`fingerprint=65d88b38e5b8f9fc439b264032e9d82b9610e63a46d5ca2be71e181fabdb49ac`（64 hex = 握手证书 SPKI SHA-256 全量），`role=owner`；`status`: mode `idle`、battery 100、charging true、thermal 0、storageFreeMb 1068、grants 1、maxViewers 5。
- 结论：短指纹 → 真实握手证书 SPKI 全量指纹的补全链路通过，落库为 Console 统一口径（小写 64 hex）。

### 2.2 在线基线（波动判定）

- 注册监控：`connection_monitor_register {deviceId:"1798048152672", host:"127.0.0.1", port:18444, local:false}`。
- 状态：`state=online`，`quality=jitter`，`condition=normal`；`rttMs` 474–535 ms（隧道链路固有延迟，高于 `JITTER_RTT_MS=150`）。
- 日志：`1798048157418 [WARN/HEARTBEAT] E_LINK_JITTER: 链路出现波动：连续 3 次延迟超过 150 ms` —— 连续 3 次采样超阈值才判 jitter，符合 `JITTER_CONSECUTIVE=3` 实现。
- 样本：`battery=100 thermal=0 viewers=0 paused=false masked=false throttled=false stoppedReason=none heartbeatAgeMs=null`（设备 `heartbeatAt=0`）。
- 快照：`data/snapshot-baseline-online.json`。

### 2.3 链路中断（退避 0.5/1/2/4/8 s 封顶 → 满 10 次转 30 s 低频 → offline）

- 注入：移除 USB 转发 `adb forward --remove tcp:18444`（断链时间约 `1798048263`）。
- 转移：`1798048264768 online->reconnecting E_RECONNECT_ATTEMPT`；`1798048273772 reconnecting->offline E_DEVICE_OFFLINE`（连续 5 次探测失败，`OFFLINE_MISS=5`）。
- 重连序列（`E_RECONNECT_ATTEMPT` 日志 `delay`）：第 1 次 0.5 s → 第 2 次 1 s → 第 3 次 2 s → 第 4 次 4 s → 第 5 次 8 s → 第 6–9 次均 8 s（封顶 `BACKOFF_MAX_MS=8000`）→ `1798048295546 E_LOW_FREQ: 自动重试已满 10 次，改为每 30 秒低频探测` → 第 10 次 30 s（`LOW_FREQ_RECONNECT_MS=30000`）。
- 终态：`state=offline, attempts=10, consecutiveMiss=10, lowFrequency=true, retryDelayMs=30000`；探测错误码在 `E_TIMEOUT` 与 `E_PROBE_ERROR` 间交替（relay 挂起触发 1.5 s 探测超时 vs 连接被拒）。
- 快照：`data/snapshot-linkdown-backoff.json`。

### 2.4 链路恢复（30 s 低频探测自动恢复）

- 注入：恢复 `adb forward tcp:18444 tcp:8443`（约 `1798048317`）。
- 恢复：下一次 30 s 低频探测成功，`1798048326237 offline->online E_PROBE_OK`；日志 `1798048326237 [INFO/STATE] E_RECOVERED: 连接已恢复，本次离线 62 秒`。
- 终态：`state=online, quality=jitter, recoveredAt=1798048326237, lastOfflineMs=62272, attempts=0, consecutiveMiss=0, lowFrequency=false, rttMs=623`。
- 快照：`data/snapshot-link-recovered.json`。

### 2.5 单测（Console Rust）

```
cargo test --offline -- real_device::tests      → 8 passed; 0 failed; 2 ignored
cargo test --offline -- connection_monitor      → 6 passed; 0 failed
  connection_monitor::tests::measured_elapsed_rtt_is_attached_to_successful_probe_observation ok
  connection_monitor::tests::backoff_switches_to_low_frequency_after_ten_attempts ok
  connection_monitor::tests::rings_are_bounded_and_offline_thresholds_match_prd ok
  connection_monitor::tests::auth_and_fingerprint_are_terminal_but_403_does_not_change_state ok
  connection_monitor::tests::samples_and_logs_respect_ring_limits ok
  connection_monitor::tests::max_managed_devices_is_enforced ok
```

## 3 验证范围对照（T09028 要求项）

| 要求项 | 本轮结论 | 说明 |
| --- | --- | --- |
| Console 对真机在线探测 / 实测 RTT | 已实测 | §2.2，RTT 474–623 ms 随样本落库，`with_measured_rtt` 单测覆盖 |
| 波动判定（连续 3 次 >150 ms） | 已实测 | `E_LINK_JITTER`，`quality=jitter` |
| 重连退避 0.5/1/2/4/8 s 封顶、满 10 次转 30 s | 已实测 | §2.3 日志序列逐条对齐常量 |
| 离线判定（连续 5 次失败） | 已实测 | `E_DEVICE_OFFLINE`，`reconnecting->offline` |
| 断链后自动恢复 + 离线时长统计 | 已实测 | §2.4，`lastOfflineMs=62272`、`E_RECOVERED`「离线 62 秒」 |
| 证书 pin 校验（错误 pin 拒绝） | 已实测（单测） | `pc_camera_server::tests::node_api_contract_end_to_end`：`--insecure` + 错误 pin 时 curl 无响应 |
| 暂停 paused / 遮罩 masked / 热保护 heat_stop / 低电量降载 throttled / 低电量停止 low_battery_stop / 限时停止 time_limit | 未实测（真机注入受限） | 这些状态由安卓 DeviceServer 的 `/api/pause` 等 POST 路由或系统条件触发，Console 侧无对应调用入口；本轮仅确认 `/api/status` 上报 `paused/masked/throttled/stoppedReason` 字段且 Console 映射 `condition_for` 有单测/PRD 对齐 |
| 认证过期 auth_expired（401） | 未实测 | 需设备端吊销 token（`/api/revoke`）；Console 侧 `error_to_observation` 401→`E_AUTH_EXPIRED` 有单测覆盖（`auth_and_fingerprint_are_terminal_but_403_does_not_change_state`） |
| 证书指纹不匹配 E_FINGERPRINT_MISMATCH | 未实测（无注入途径） | 单测覆盖同状态机分支 |
| 设备休眠 / Wi-Fi 切换 | 未实测 | 本轮通道为 USB `adb forward` + Tailscale，Wi-Fi 开关不影响该通道；断网等价注入采用移除转发（§2.3）。休眠未单独注入 |
| 心跳年龄阈值 60 s / 180 s | 未实测 | 真机 `/api/status.heartbeatAt=0`，监控采样 `heartbeatAgeMs=null`，60/180 s 告警在真机不可触发 |
| 重连后错过事件增量（since + nextCursor） | 未实测 | 属事件拉取链路，未纳入本轮链路监控采样 |
| 60 s 通知冷却 / 诊断包脱敏 / 三端 Demo 一致性 / 码率（bitrateKbps） | 未实测 | 设备 `bitrateKbps=0`（idle 无直播）时 Console 记 `None`；其余项分别属通知层、诊断包层与 Demo 走查范围（Demo 走查见 `docs/evidence/t09027/`） |

## 4 结论

- 本轮在真机上实测通过：配对（短指纹补全）、在线探测与 RTT 采样、波动判定、断链重连退避全序列、离线判定、自动恢复与离线时长统计；并修复两处会阻断真机接入的 Console 缺陷（短指纹口径、自签证书 pin 组合）。
- 未实测项已在 §3 逐条列明（均为设备侧状态注入/通知层/事件增量/诊断包层），不声称已验证。
- 复验步骤：Console 启动后注册真机（host 127.0.0.1:18444，local=false），移除 adb forward 观察退避与离线，再恢复 forward 等待 ≤30 s 恢复；采集 `connection_monitor_list / samples / logs` 对照 §2 数据。