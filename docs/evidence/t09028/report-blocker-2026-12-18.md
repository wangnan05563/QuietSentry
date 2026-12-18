# T09028 · 三期连接监控异常链路真机联调阻塞记录

- 日期：2026-12-18
- 任务：T09028（来源 T09025，依赖 T09026）
- 结论：**环境阻塞，未执行真机联调；任务保持 todo 并标注【缺环境】，不归档。**

## 环境检查证据

- `adb devices -l`：`List of devices attached` 为空（0 台设备）。
- `Get-PnpDevice -PresentOnly` 按 Android/ADB/Pixel/Xiaomi/HUAWEI/OPPO/vivo 过滤：无匹配设备。
- 当前环境为 Windows 本机（`client:582478:4285247746214928`），无 Android 真机在线，无法注入强制断网、休眠、热保护停止、低电量降载/停止、限时停止、paused、masked、auth_expired、证书指纹不匹配等真机异常链路。

## 依赖与补验步骤（真机接入后）

1. 连接一台可调试 Android 设备并确认 `adb devices -l` 出现设备，安装对应 QuietSentry APK。
2. 在 Console 启动后接入该设备，确认真实 `/api/status` 2000ms 探测链路（当前 T09026 页面以 devices 快照驱动，真实探测适配器需对接 `ConnectionProbeTracker.record`，并补 `heartbeatAgeMs` 字段映射）。
3. 逐项执行并记录实测 RTT/码率/耗时：强制断网/Wi-Fi 切换、休眠、`stoppedReason=heat_stop`、低电量 throttled、低电量停止、限时停止、paused、masked、auth_expired、`E_FINGERPRINT_MISMATCH`。
4. 校验波动（>150ms×3 或码率<中位 50%×10s）、退避 0.5/1/2/4/8s 封顶与满 10 次 30s 低频、离线（miss≥5 或 ≥15s）、心跳 60s/180s、重连后错过事件增量拉取（since+nextCursor）、60s 通知冷却、诊断包脱敏。
5. 记录 Demo 规则与 Console 实现输出一致性（Demo 1 tick=1s 仅演示口径，不替代 2000ms 产品口径）。
6. 按 docs/README.md 规则将 `report-*.md` 与必要截图归档到 `docs/evidence/t09028/`，并回填 16 号 PRD 验证声明/修订记录。

## 验证缺口

- 真机异常链路、真实网络 RTT/码率数据、三端（Android/Console/Demo）实测一致性均未验证。
- T09026 的真实 HTTP 周期探测与真实设备心跳年龄映射仍属实施/联调缺口，需随真机环境补齐后再验收。