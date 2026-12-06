# T07025 USB 调试 PC 端监控安卓全链路联调报告

- 日期：2026-12-04
- 分支/基线：`main`，起点 `cedaae6`
- 验证对象：真实手机 `R5CR716VVEM`（Samsung SM-G9980，Android 15 / API 35，1440×3200）
- App 版本：`0.1.0-20261202.1`
- 连接方式：USB ADB 直连；Wi-Fi 已关闭（测试时 `wifi_on=0`）
- 测试脚本：`tools/verify/pc_link_check.py`（本次修复后）
- 原始报告：`tools/verify/ui-artifacts/pc-link-report.json`（该临时证据已清理，commit 814baba；永久副本 `docs/evidence/t07025/data-pc-link-report-2026-12-04.json`）
- 证据截图：`docs/evidence/t07025/img-guard-2026-12-04.png`；设备/端口证据：`docs/evidence/t07025/data-usb-evidence-2026-12-04.txt`

## 1. 结论

**协议与数据链路：通过（PASS）。** PC 经 USB `adb forward tcp:18444 tcp:8443` 访问手机端 DeviceServer，完成设备识别、ECDH 配对、状态/事件读取、JPEG 快照、MJPEG 实时流、成员权限拒绝与无令牌 401；全程 `/api/info` 与 `/api/status` 均为 `mode=guard`，未使用 Wi-Fi 或模拟器。

**PC Console 展示层：未通过（展示层缺口）。** `console` 仍是本地演示数据：配对只生成本地随机凭据，设备列表来自 `initialDevices`，画面是 `CameraScene` 演示 SVG；真实 MJPEG 仅生成 URL，没有把流渲染到界面。因此本次能确认“USB → 手机服务端 → PC 测试客户端”的链路，但不能宣称“PC 监控界面已能展示真机实时画面”。该缺口需另立 Console 接入任务，或在本单验收口径中明确降级为协议层联调。

## 2. 设备识别证据

```text
$ adb devices -l
R5CR716VVEM  device product:p3qzcx model:SM_G9980 device:p3q transport_id:12

$ adb forward --list
R5CR716VVEM tcp:18444 tcp:8443
```

```text
SM-G9980
15
35
Physical size: 1440x3200
adb_enabled=1
wifi_on=0
```

`/api/info` 返回：

```json
{"id":"75:D0:4D:8F:4F:D2:61:D7","name":"SM-G9980","model":"SM-G9980",
 "appVersion":"0.1.0-20261202.1","port":8080,"tlsPort":8443,
 "tlsFingerprint":"E1:07:73:99:BB:AE:51:28","mode":"guard","hasOwner":true}
```

## 3. USB 通信建立

- `adb forward` 将 PC 本机 `18444` 映射到手机 `8443`；请求地址为 `https://127.0.0.1:18444`，流量经 USB 传输，不经过手机 Wi-Fi。
- 测试期间关闭 Wi-Fi（`wifi_on=0`），USB 设备仍在线，`/api/info`、`/api/pair`、`/api/status` 正常。
- ECDH 配对返回 `role=member`，TLS 指纹与设备信息一致；无令牌 `/api/status` 返回 401。

## 4. 数据流转与完整性

最终一轮（Wi-Fi 关闭、`mode=guard`）实测：

| 检查 | 结果 | 耗时/数据 |
| --- | --- | --- |
| `/api/info` 设备发现 | 200 | avg 53.4ms（min 29 / max 111） |
| `/api/pair` ECDH 配对 | 200 | 29ms，role=member |
| `/api/status` 状态 | 200 | avg 32.0ms（min 26 / max 42） |
| `/api/events?limit=5` 事件 | 200 | avg 24.2ms，取到 5 条 |
| `/api/integration` | 404 | 未开启时按设计隐藏 |
| `/api/snapshot` 快照 | 200 | 23ms，JPEG 头有效，6123 B |
| `/api/live` MJPEG | 200 | 103ms，首个 JPEG 帧有效，首块 8192 B |
| `/api/pause`（member） | 403 `owner_required` | mode 仍为 guard，未中断值守 |
| `/api/status` 无令牌 | 401 | 鉴权拒绝生效 |

测试时 `/api/status` 关键字段：`mode=guard`、`battery=89`、`charging=true`、`thermal=2`、`storageFreeMb=5801`、`grants=2`、`watching=0`、`frameCached=true`、`heartbeatAt` 有效。事件列表返回 5 条样本，说明手机端 EventStore 已向 PC 提供可解析数据；本轮未做长时间逐条比对，故“无丢包/无乱序”只能作为短时抽样结论，不能替代长稳测试。测试产生的 member 授权已在手机配对页撤销，授权恢复为 `1/5`；测试后 Wi-Fi 已恢复。

## 5. 问题与处置

### D1（已修复）MJPEG 读流把长连接误计为 15 秒

- 现象：`/api/live` 在旧脚本中 `read()` 等到流关闭/超时才返回，报告出现 `15038ms`、`15034ms`，容易被误判为链路时延。
- 根因：MJPEG 是无上限长流，不能按普通响应整体读取。
- 修复：`pc_link_check.py` 按 4KB 小块读取，遇到首个 JPEG EOI 即停止；报告只统计首帧时延。
- 结果：同一链路首帧耗时降至 `51ms`、`103ms`、`337ms`（不同帧大小/热状态），不再出现 15 秒假时延。

### D2（已修复）ECDH 配对断言把 token 当布尔值

- 现象：报告 `checks[0].ok` 曾是 token 字符串，而不是 `true/false`，机器可读性错误。
- 根因：`paired = status == 200 and grant.get("token")` 返回 token 本身。
- 修复：改为 `bool(status == 200 and grant.get("token"))`；最终报告所有 `ok` 均为布尔值。

### D3（未修复，P1，展示层）Console 未接真实设备链路

- `console/src/App.tsx` 的 `pairDevice` 只把设备加入本地列表，并调用 `credential_provision` 生成随机 token，不调用手机 `/api/pair`。
- 初始设备来自 `initialDevices`，实时画面使用 `CameraScene` 的 SVG 演示，不是 `/api/live` 的真实帧。
- `console/src-tauri/src/stream.rs` 有 `build_mjpeg_endpoint` 和 MJPEG 分帧解析，但 UI 只调用 `handleStreamEndpoint` 展示 URL，没有消费流；解析器仍标 `dead_code`。
- 影响：协议层已通，但用户在 PC Console 里仍看不到真机画面。已建派生单 **T07048**（`【AI回写待审核】QuietSentry Console 接入 USB/MJPEG 真机监控链路`）承接；本单不宜把它算作已通过。

### D4（环境约束，非通信缺陷）高温保护会中断值守

- 测试中两次出现 `thermal=3`（SEVERE），约 30 秒后 `CaptureService` 触发 `PowerGuard` 自动停止，`/api/info` 由 `guard` 转 `idle`；重新开始值守并在 `thermal=2` 时复测，链路全部通过。
- 这是既有电源/热策略的设计行为，不是 USB 或协议解析 Bug；但 PC 侧目前只能看到 `mode=idle`，看不到停止原因（`/api/status` 未暴露 `stoppedReason`）。建议 Console 或状态 API 增加停止原因展示，避免被误判为“USB 掉线”。

### D5（待确认，P2）待机态仍可返回缓存帧

- 首轮在 `mode=idle` 时，`/api/snapshot` 仍返回 6741 B JPEG，`/api/live` 也能返回 JPEG 数据；此时 `frameCached=true`，并非新采集。
- 风险：客户端如果不校验 `mode`/`frameCached`，会把缓存帧误认为实时监控。Console 接入真实链路时必须同时展示“实时/缓存”状态，不能只按 HTTP 200 判定在线。

## 6. 验收口径

| 期望项 | 结果 |
| --- | --- |
| 真实安卓手机，非模拟器 | 通过（R5CR716VVEM） |
| USB 调试通信，非 Wi-Fi 直连 | 通过（Wi-Fi 关闭，adb forward） |
| 设备识别日志 | 通过（`adb devices -l` + `/api/info`） |
| USB 通信建立证据 | 通过（forward + TLS 指纹 + ECDH 200） |
| 手机到 PC 的数据流转 | 通过（status/events/snapshot/live 均 200） |
| 协议解析与鉴权 | 通过（member 403、无 token 401、integration 404） |
| PC 监控界面真实展示 | **未通过**（Console 仍为 mock，见 D3） |
| 长稳/丢包统计 | 未覆盖（仅短时抽样，见 §4） |

**最终判定：USB 协议链路联调通过；PC 端监控 UI 真实展示未完成，整体验收需拆分为“链路通过 + Console 接入待办”。**
