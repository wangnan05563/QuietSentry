# QuietSentry 二期「未验证任务」复核（2026-12-20）

基线：`D:\Code\QuietSentry` main `58ff55f`（本轮新增测试改动 `44aea35`），宿主 `DESKTOP-G10O4NL`（Windows，8 逻辑核，HP HD Camera）。
范围：二期项目（`c0c7930f-dad2-4526-90d4-e11f826042df`）`scope=pending` 中 23 条 `done + verified=false` 任务（另 3 条 `todo` 为缺环境任务：T07197/T07154/T06995，不在本轮）。

## 1 本轮实测证据（全部在本机重新执行）

| 证据 | 命令 | 结果 |
| --- | --- | --- |
| 前端全量单测 | `console\node_modules\.bin\vitest.cmd run` | 94 文件通过 / 3 skipped；557 用例通过 / 4 skipped；178.41s |
| monitor 模块单测 | `vitest run src/monitor` | 21 文件 / 104 用例全部通过 |
| 类型检查 | `tsc --noEmit -p tsconfig.json` | 退出码 0 |
| Rust 库全量单测 | `cargo test --release --lib`（`CARGO_TARGET_DIR=D:\qs-target`） | **96 passed / 0 failed / 4 ignored**，15.34s |
| 真机 50 次连续启停 | `QS_SMOKE_CYCLES=50 ... real_camera_smoke --ignored --nocapture` | **1 passed**，17.16s，0 崩溃；`prewarm_ms=908`、`first_frame_ms=645`、稳态 `fps=15.2`（640×480）、二次启用首帧 **3 ms**；句柄 257（基线）→ 390（首开后）→ 全程 392–395 平稳（采样 21 次）→ 50 轮 `enabled=false` |
| 渲染性能真实引擎实测（T09055 补测） | esbuild 打包生产 `renderPerf.ts` → 本机 Edge 159（Chromium 内核）headless + CDP 执行 `__runBench()` | 3 次运行：5000 条筛选 **0.4 ms**（≤200 ms）；1800 点 Canvas 2D 重绘 P95 **0.30–0.40 ms** / Max **1.0–1.7 ms**（≤8 ms）；5000 行虚拟滚动 rAF 181 帧 **55.20 / 56.24 / 56.90 fps**（≥55 fps），仅渲染 **18 行**；`listVerdict.passed`、`chartVerdict.passed` 均 true |

原始记录：`smoke-50cycles.log`、`smoke-50cycles-handles.csv`、`render-bench-edge.md` + `render-bench-edge-run{1,2,3}.json`（同目录）。

Rust 单测中与本轮判定直接相关的通过项：
- `cert_pin::tests::*` 7 项（含 `builds_curl_pinned_pubkey_from_full_sha256_fingerprint`、`rejects_short_or_empty_fingerprint_instead_of_falling_back_insecure`）；
- `pc_camera_server::tests::node_api_contract_end_to_end`：真实 HTTPS 节点 + `curl --pinnedpubkey`（正确 pin 成功 / 错误 pin 拒绝）、HTTP 端口非 `/api/info` 一律 403 `https_required`、缺令牌 401、配对码失败 5 次锁定、`stop()` 耗时断言 `< 1000 ms`；
- `credentials::tests::roundtrips_token_through_windows_credential_manager`、`roundtrips_ai_key_through_windows_credential_manager`（真实 Windows 凭据管理器往返）。

运行期接线核对（`console/src` 引用扫描）：
- 已接线：`localBoundary`（runtime.ts、diagnostics.ts）、`fingerprintFuse`、`renderPerf`、`soakVerifier`、`frameVault`、`permissionIsolation`、`resourceRelease`、`coldStart`（runtimeBridge.ts / main.tsx）、`secretStorageGuard`（App.tsx）、`linkMetrics`（diagnostics.ts）。
- 尚未被运行期引用的 TS 模块（仅单测覆盖；对应能力当前由 `pcMonitor.ts` / Rust 实现承担）：`backoffPolicy`、`cameraNodeService`、`cameraPreviewPipeline`、`cameraRecovery`、`cameraRegistry`、`connectionStateMachine`、`nodeAccessPolicy`、`probeScheduler`。

## 2 逐条判定（23 条）

### 2.1 本轮转为 `done + verified`

| 任务 | NFR | 复核结论与证据 |
| --- | --- | --- |
| T09036 真实证书 Pin 校验 | NFR-PCM-S2 | `cert_pin.rs` 7 单测通过；`real_device.rs` 经 `apply_pin` 为所有带令牌请求加 `--pinnedpubkey`，缺 pin 直接拒绝；节点 e2e 用真实 curl 对正确/错误 pin 做成功/拒绝对照。→ verified |
| T09037 本地直连数据边界 | NFR-PCM-S1 | `localBoundary.test.ts` 4/4；运行期接线 `monitor/runtime.ts`（设备注册前校验）与 `diagnostics.ts`（导出前扫描公网 URL）。→ verified |
| T09045 日志敏感信息脱敏 | NFR-PCM-S4 / 08 | `diagnostics*.test.ts` 8/8（含 500 日志+180 样本导出 <500 ms、二次扫描中止）；`diagnostics.ts` 导出前脱敏接线。→ verified |
| T09046 指纹变更熔断 | NFR-PCM-S5 | `fingerprintFuse.test.ts` + `config.test.ts` 11/11；已接入 `ConnectionMonitorPage.tsx` 探测循环（指纹变化/401 锁存并清空内存帧）。→ verified |
| T09048 本地摄像头实时推流 | NFR-PCM-09 | 复用 T09163 真机复验：首帧 537/655 ms（本轮再测 645 ms）≤1.5 s；15.1–15.2 fps；CPU 0.149 核=3.7%（4 核口径）；内存相对基线 +25.8 MB；2h 浸泡 0 崩溃 / 0 错误；Rust 直接采集推帧。→ verified |
| T09050 节点服务默认关闭 | NFR-PCM-S7 | Rust `PcCameraNodeManager` 初始 `running=false`，`stop()` 停线程并注销 mDNS（代码 + `node_api_contract_end_to_end` 实测停止 <1 s）；`cameraNodeService.test.ts` 5/5；无 UPnP 调用。→ verified |
| T09051 画面内存隔离管理 | NFR-PCM-S10 | `frameVault.test.ts` 4/4；接线 `runtimeBridge.ts`、`PcCameraPage.tsx`、`diagnostics.ts`（仅内存 ≤4 帧、不落盘、诊断包扫描帧数据）。→ verified |
| T09052 资源快速释放机制 | NFR-PCM-11 | `resourceRelease.test.ts` 5/5；`runtimeBridge.ts` / `PcCameraPage.tsx` 具名句柄释放接线；**本轮新增真机 50 次连续启停通过（17.16 s，句柄 392–395 稳定）**；节点 `stop()` <1 s 断言通过。→ verified |
| T09057 权限隔离与审计 | NFR-PCM-S9 | `permissionIsolation.test.ts` 4/4；`runtimeBridge.ts` `performMonitorAction` 在 `PcCameraPage.tsx` 对暂停/恢复、启停节点做拦截（`E_AUTH_DENIED`）；Rust 节点侧 15 处远程动作以 `remote` 身份写审计日志，e2e 实测 HTTP 非 https 接口 403、缺令牌 401。→ verified |
| T09055 优化图表与列表性能 | NFR-PCM-06/07 | **本轮补测**：生产 `renderPerf.ts` 未 mock，在本机 Edge 159（WebView2 同源 Chromium 内核）headless 中经 CDP 实测 3 次：5000 条日志筛选 0.4 ms ≤ 200 ms；5000 行列表 rAF 虚拟滚动 55.20–59.73 fps ≥ 55 fps 且仅渲染 18 行（`virtualized=true`）；1800 点 60 s 窗口 Canvas 2D 重绘 P95 0.3–0.4 ms、Max ≤1.7 ms ≤ 8 ms；`listVerdict.passed`/`chartVerdict.passed` 均 true。证据：`render-bench-edge.md`、`render-bench-edge-run{1,2,3}.json`。残余风险：headless 无真实窗口合成器、未叠加实时摄像头画面同屏；宿主 80–95% 高负载下滚动 fps 余量较窄。→ verified |
| T09054 验证远程观看流媒体 | NFR-PCM-10 / S8 | **本轮补测**：真实摄像头 + 真实 `PcCameraNodeManager`（真实 TLS/mDNS/配对）+ 5 路 `curl /api/live?quality=main` 连续 10 分钟：5 路全部 HTTP 200、`time_total` 600.00–600.01 s（无提前断开）、首帧 37.5–57.0 ms（LAN IP 单路 42.9 ms）、每路 ≈146 MB（10 fps）、19 次采样 `watching=5`、相机 15.1–15.2 fps / `err=None`、本进程 CPU 0.183 核 avg（8 核口径 2.3%，max 3.4%）≤ 25%、工作集 23–24.5 MB、`stop_ms=6`。**过程中发现并修复阻断缺陷**：`PcCameraManager` 的 `Drop` 在任意克隆体释放时置位共享 `stop`，节点首个 HTTPS 请求返回即停采集（409 `not_running`），已改为句柄计数仅在最后一个句柄释放时停止，并新增回归单测 `clone_drop_does_not_stop_capture`；`cargo test --release --lib` 97 passed / 5 ignored。证据：`docs/evidence/T09054/report-T09054.md` 及同目录原始日志/采样。残余风险：5 路观看为本机回环接入，未覆盖跨设备 Wi-Fi 观看端与 Android 观看端 UI 解码。→ verified |

### 2.2 仍保留 `done + verified=false`（验证缺口未闭合）

| 任务 | NFR | 回落原因（本轮复核确认） | 去向 |
| --- | --- | --- | --- |
| T06735 冷启动与交互响应 | NFR-01/09 | 需空载宿主对当前二进制跑 30 次冷启动；本轮宿主 CPU 采样 36–47%，不构成受控样本 | 需空载环境重跑 `measure-startup.ps1` |
| T06736 四路资源与稳定性验收 | NFR-05/06/12 | 需 4 台真实 Android 设备或 ≥29.5 GB 连续磁盘的 4 台 AVD；当前 C/D 各约 4.5 GB 可用 | 缺设备 |
| T06992 推广素材与 Social preview | — | 仓库页 `og:image` 仍为默认卡片，GitHub 无上传 API | 需人工网页上传 `docs/promo/01-cover.png` |
| T09040 2s 状态轮询调度 | NFR-PCM-01/04 | 4 设备 30 分钟 CPU≤1% / 内存≤80 MB 未实测；`probeScheduler.ts` 尚未被运行期引用 | 缺设备；接线缺口已登记 |
| T09041 重连与离线状态机 | NFR-PCM-02 | 设备端状态变化 → 总览可见 P95 ≤2.0 s 未做真机压测；模块未接线 | 需真机 + 接线 |
| T09042 实时链路指标计算 | NFR-PCM-01 | 本轮补做真机 LAN 2 s 节拍探测（生产 `linkMetrics.ts`）：第 1 次 306 s 后应用被设备 ROM 后台策略强停（非崩溃，此前 158 采样全成功）；第 2 次 0–990 s 共 495 采样、493 成功（99.6%）、RTT P50 246.6 ms / P95 739.2 ms / 抖动 134.5 ms，990 s 起手机 Wi-Fi 休眠整机离线，未跑满 30 分钟；码率与窗口内页面展示未采 | 需可控常亮的真机 30 分钟；见 `docs/evidence/T09042/report-T09042-partial.md` |
| T09043 完善重连退让机制 | NFR-PCM-13 | 30 台设备并发排队复验缺环境 | 并入 T07197 |
| T09044 DPAPI 令牌安全存储 | NFR-PCM-S3 | 凭据管理器往返单测本轮通过；SQLite / 崩溃转储 0 明文令牌取证未做 | 需真机配对后取证 |
| T09047 摄像头设备枚举管理 | NFR-PCM-12 | 真实枚举可用（HP HD Camera），但热插拔/权限变化的真机注入未做；`cameraRegistry.ts` 未接线 | 需真机热插拔 |
| T09049 摄像头异常热恢复 | NFR-PCM-12 | USB 拔插 / 睡眠唤醒 / 权限撤销注入未做；`cameraRecovery.ts` 未接线 | 需真机故障注入 |
| T09053 验证 24h 运行稳定性 | NFR-PCM-05 | 真实 24h 墙钟挂机未跑（仅有模拟等效） | 需隔离环境 24h |
| T09056 调优冷启动交互时间 | NFR-PCM-03 | 30 次真冷启动 P95 未测（本轮宿主有负载） | 同 T06735 |

## 3 风险与后续

- 上表 8 个 TS 模块（`probeScheduler` / `connectionStateMachine` / `backoffPolicy` / `cameraRegistry` / `cameraRecovery` / `cameraPreviewPipeline` / `nodeAccessPolicy` / `cameraNodeService`）目前只有单测，未被运行期页面引用；对应能力由 `pcMonitor.ts` 与 Rust `pc_camera.rs` / `pc_camera_server.rs` 实际承担。是否接线或删除重复模块，建议产品/研发决策后再建单。
- 真机/长稳缺口与 `docs/evidence/T09168/report-T09168.md` §4、T09163 复验报告、T07197/T07154 口径一致，本轮未发现需要新增派生单的未登记实现缺口。
- T09055 的渲染性能已在真实 Chromium 引擎达标（见 §2.1 与 `render-bench-edge.md`），但未覆盖 Tauri WebView2 窗口内与 15 fps 摄像头画面同屏叠加的满场景；若目标机实际使用中出现掉帧，需单独复测并追查预览 `<video>` 合成与日志刷新频率。