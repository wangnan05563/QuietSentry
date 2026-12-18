# T09168 NFR 模块接线与验收报告

日期：2026-12-18
范围：PRD-16《PC 端监控》§9/§10/§12 NFR 模块运行期接线与验证。

## 1. 运行期调用证据

| NFR 模块 | 运行期接入点 | 实际行为 | 验证 |
| --- | --- | --- | --- |
| `monitor/localBoundary.ts` | `monitor/runtime.ts` `registerMonitorDevice`；`diagnostics.ts` `exportDiagnosticBundle` | 监控设备注册前校验仅局域网/本机直连地址；诊断包导出前扫描公网 URL 并阻止导出 | `localBoundary.test.ts` 4 通过；`diagnostics*.test.ts` 12 通过 |
| `monitor/ipcAllowlist.ts` | `monitor/runtime.ts`、`monitor/pcCamera.ts` `call()` | 所有前端 IPC `invoke` 经白名单校验；仓库实测 35 个命令全部在白名单内 | `ipcAllowlist.test.ts` 通过 |
| `monitor/fingerprintFuse.ts` | `pages/ConnectionMonitorPage.tsx` 探测循环 | 设备携带完整 64 位固定指纹时创建熔断器；证书指纹变更/401 触发锁存停连，清空内存帧与详情缓存并写 `E_FINGERPRINT_FUSE` 日志 | `fingerprintFuse.test.ts` 6 通过；`reconnectStore`/`connectionStateMachine` 既有 19 通过 |
| `monitor/frameVault.ts` | `monitor/runtimeBridge.ts`、`pages/PcCameraPage.tsx`、`diagnostics.ts` | 预览帧仅写内存帧仓（≤4 帧），关闭/熔断/退出清空；诊断导出继续执行帧数据/查询串扫描 | `frameVault.test.ts` 4 通过；`runtimeBridge.test.ts` 通过 |
| `monitor/permissionIsolation.ts` | `monitor/runtimeBridge.ts`、`pages/PcCameraPage.tsx` | 摄像头/节点启停操作经权限矩阵判定并写入内存审计轨迹（本机允许、远程仅观看/变焦/暂停） | `permissionIsolation.test.ts` 4 通过；`runtimeBridge.test.ts` 通过 |
| `monitor/renderPerf.ts` | `pages/ConnectionMonitorPage.tsx` | 遥测曲线改用 `buildChartGeometry` + `drawTelemetryChart` 并记录单帧耗时；日志筛选改用 `filterLogs` 并监控 200ms 预算 | `renderPerf.test.ts` 6 通过；`runtimeBridge.test.ts` 通过 |
| `monitor/resourceRelease.ts` | `monitor/runtimeBridge.ts`、`pages/PcCameraPage.tsx` | 摄像头与节点监听端口/mDNS 注册具名句柄；关闭/停止/退出按固定顺序释放并记录 1s 预算超时日志 | `resourceRelease.test.ts` 5 通过；`runtimeBridge.test.ts` 通过 |
| `monitor/coldStart.ts` | `main.tsx`、`monitor/runtimeBridge.ts` | 启动即打点 `processStart/windowCreated`，首帧与总览可交互时完成记录并保存最近 30 次样本 | `coldStart.test.ts` 5 通过；`runtimeBridge.test.ts` 通过 |
| `monitor/soakVerifier.ts` | `monitor/runtimeBridge.ts`、`pages/ConnectionMonitorPage.tsx` | 连接监控探测循环持续记录运行样本，按 24h 口径计算内存/崩溃/连接泄漏结论 | `soakVerifier.test.ts` 4 通过；`runtimeBridge.test.ts` 通过 |

## 2. 配置与权限核对

- `console/src-tauri/capabilities/default.json` 仅保留 `core:default`，未开放 shell/fs/网络/进程等能力。
- 前端源码 `invoke("...")` 去重共 35 个命令，逐一比对 `IPC_ALLOWLIST` 无遗漏。
- 监控相关命令（`connection_monitor_*`、`pc_camera_*`、`pc_camera_node_*`、`real_device_*`）均在白名单内。

## 3. 构建与测试证据

- `console/node_modules/.bin/tsc.cmd -b`：退出码 0。
- `vitest run` 12 个 NFR/诊断测试文件：55 个用例全部通过。
- `vite build`：待本轮最终构建后补充（见提交记录）。

## 4. 环境缺口（未伪造实测）

| 验收项 | 当前状态 | 缺口与补测方式 |
| --- | --- | --- |
| NFR-PCM-05 24h soak（内存≤50MB、0 崩溃、0 连接泄漏） | 未完成 | 当前仅完成样本采集与判定器接线；需隔离环境 + 模拟设备连续运行 24h（`tools/verify/monitor-soak-24h.mjs` 产物）后判定 |
| NFR-PCM-03 冷启动 P95≤2s（30 次） | 未完成 | 已记录每次启动样本；需空载宿主连续启动 30 次统计 P95 |
| NFR-PCM-04 4 台设备 30 分钟 CPU≤1%/内存≤80MB | 未完成 | 需 4 台真实/模拟设备与性能监视工具采样 |
| NFR-PCM-07 图表单帧≤8ms | 运行期已埋点 | 代码已实测并判定；仍需在目标机上采样 60s 窗口确认 P95 |
| NFR-PCM-11 连续启停 50 次 | 逻辑已接线 | 需真机摄像头连续启停 50 次并检查端口/句柄无残留 |
| NFR-PCM-09/10/12 摄像头采集/远程观看/故障恢复 | 未完成 | 需真机摄像头、安卓观看端与 USB/权限/休眠故障注入 |