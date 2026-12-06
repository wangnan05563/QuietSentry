# T07154 Wi-Fi 断开/重连 3 次验收（2026-12-05）

## 方法

- 用户指令：原“USB 拔插 3 次”改为“Wi-Fi 断开/重连 3 次”验收。
- 设备：Samsung SM-G9980（`R5CR716VVEM`，Android 15），QuietSentry `0.1.0-20261203.2`（vc83）。
- 无线 ADB：`192.168.1.34:5555`；设备 Wi-Fi 首轮曾从 `192.168.1.239` 变为 `192.168.1.34`。
- 设备端用 `setsid` 运行 3 轮脚本：`svc wifi disable` → 20s → `svc wifi enable` → 40s；每 5s 记录 `pidof com.quietsentry.app`。
- PC 每 3s 通过 mDNS 解析设备地址并访问 `https://<ip>:8443/api/status`，记录 HTTP 状态与 `mode`。
- 设备端时钟比 PC 快约 18s；下表统一用 PC 采样时间，恢复耗时按 PC 采样首尾计算。

## 结果

| 轮次 | 断开（PC） | 恢复（PC） | 恢复耗时 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 17:53:35.628 | 17:53:55.375 | 19.7s | HTTP 200，`mode=guard` |
| 2 | 17:54:34.521 | 17:54:59.523 | 25.0s | HTTP 200，`mode=guard` |
| 3 | 17:55:37.427 | 17:55:57.228 | 19.8s | HTTP 200，`mode=guard` |

- 3/3 轮恢复；三轮期间 App PID 始终为 `27713`，未崩溃、未重启。
- 每轮 Wi-Fi 关闭期间，设备端心跳仍持续记录同一 PID；恢复后 `mode=guard`。
- 最终状态：`battery=100, thermal=1, storageFreeMb=6764, throttled=false, stoppedReason=none`。
- 验收后已通过 Owner `/api/pause` 暂停采集，最终 `mode=idle, paused=true`，存储约 6.6GB。

## 关键发现

1. **API 层 3/3 通过**：Wi-Fi 断开 20s 后恢复，服务在 19.7–25.0s 内重新可访问，进程未重启。
2. **DHCP 会换 IP**：首轮 17:47–17:50 的断连把设备地址从 `192.168.1.239` 换成 `192.168.1.34`；固定写 `.239` 的 Console/脚本会一直离线。第二轮起 mDNS 能发现 `.34`，PC 采样全程使用 `.34`。
3. **Console 自动恢复未完全证明**：如果 Console 仍保存旧 IP，Wi-Fi 恢复后不会自动改地址；需要 DHCP 静态租约，或让 Console 通过 mDNS/设备发现更新地址。当前只能确认 API 能恢复，不能把固定 IP Console 当作已通过。
4. 2h 长稳仍未完成：设备当前剩余约 6.6GB，guard 约 124MB/min，2h 需约 14.9GB；需先清理旧片段。

## 证据

- `docs/evidence/t07154/data-wifi-cycles-2026-12-05.csv`：PC 端 43 个采样点，33 个 HTTP 200、10 个超时。
- `docs/evidence/t07154/log-wifi-cycle2-2026-12-05.log`：设备端 3 轮心跳，PID 始终 `27713`。
- `docs/evidence/t07154/log-wifi-cycle1-2026-12-05.log`：首轮 3 轮断连时间戳（该轮发生 `.239 → .34` 的 DHCP 变化）。
