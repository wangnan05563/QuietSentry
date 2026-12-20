# T09054 远程观看流媒体 10 分钟 5 路并发实测报告（2026-12-20）

关联需求：NFR-PCM-10（远程观看流媒体：首帧 P95 ≤ 2.0 s、主码流 10 分钟无断流、5 路并发发送端 CPU ≤ 25%、多观看端复用同一编码帧）、NFR-PCM-S8（节点访问策略，由既有 e2e 契约测试覆盖）。

## 1 本轮发现并修复的阻断缺陷（pc_camera.rs）

- 现象：在真实摄像头 + 真实节点服务（`PcCameraNodeManager`）下，一旦节点收到第一个 HTTPS 请求（包括 `/api/pair`），摄像头采集线程立即退出，`/api/live` 与 `/api/snapshot` 均返回 `409 not_running`，`camera.status()` 变为 `running=false, fps=0`（`last_error=None`，说明是 `stop` 标志被置位而非设备错误）。
- 根因：`PcCameraManager` 派生了 `Clone`，且 `impl Drop for PcCameraManager` 无条件执行 `self.stop.store(true)`。`stop` 是 `Arc<AtomicBool>`，由所有克隆体共享；节点服务为每个 HTTP/HTTPS 连接线程 `camera.clone()` 一份管理器，连接处理完（如 `/api/pair` 返回后）释放这份克隆体，即把共享 `stop` 置为 true，采集线程随之退出。
- 为何旧测试没暴露：`node_api_contract_end_to_end` 使用 `inject_test_frame` 注入黑帧，不启动真实采集线程；`real_camera_smoke` / `real_camera_soak` 直接持有单个管理器，不经过节点连接线程克隆。
- 修复（`console/src-tauri/src/pc_camera.rs`）：去掉 `#[derive(Clone)]`，新增 `handles: Arc<AtomicUsize>` 句柄计数；手写 `Clone` 时 `fetch_add(1)`，`Drop` 时 `fetch_sub(1)` 且仅当返回值 == 1（最后一个句柄）才 `stop.store(true)`。
- 回归测试：`pc_camera::tests::clone_drop_does_not_stop_capture`（克隆体释放不置位停止标志；仍有存活句柄时释放原句柄不停采集；最后一个句柄释放后才置位）。

## 2 新增长稳测试（pc_camera_server.rs，`#[ignore]`）

`pc_camera_server::tests::real_node_five_viewer_soak`：真实摄像头（HP HD Camera）→ `PcCameraManager::enable` 等首帧 → 真实 `PcCameraNodeManager::start()`（真实 TLS + mDNS）→ 真实 HTTPS `/api/pair` 配对取 Owner 令牌 → 本机 LAN IP 单路首帧时延 → 并发 5 个 `curl` 以 `--max-time 600 -o NUL -w` 拉取 `/api/live?quality=main`（主码流 10 fps）→ 每 30 s 采样 `watching`、相机 `fps`、`frame_seq` → 结束后校验每路 HTTP 200、首帧时延、连接时长、接收字节，并校验 5 s 内名额归还与 `stop()` 耗时。支持 `QS_SOAK_VIEWERS` / `QS_SOAK_SECONDS` 覆盖。

## 3 实测结果（2026-12-20，宿主 DESKTOP-G10O4NL，Windows，8 逻辑核；运行期间宿主本身有其他负载）

命令：
```
$env:QS_SOAK_VIEWERS=5; $env:QS_SOAK_SECONDS=600
D:\qs-target\release\deps\quietsentry_console_lib-*.exe pc_camera_server::tests::real_node_five_viewer_soak --ignored --nocapture
```

原始日志：`soak5-5viewers-10min.log`；进程 CPU/内存采样（外部每 10 s）：`soak5-5viewers-10min-samples.csv`。

| 指标 | 实测 | 验收口径 | 结论 |
| --- | --- | --- | --- |
| 并发观看端 | 5 / 5 全部 HTTP 200；t=30s…570s 共 19 次采样 `watching=5`；t=600s 为 1（5 路同时到达 `--max-time` 退出瞬间） | 5 路并发 | 通过 |
| 首帧时延（连接开始→首帧字节） | 5 路：**37.5 / 45.8 / 47.1 / 48.7 / 57.0 ms** | P95 ≤ 2.0 s | 通过（历史首帧路径为 127.0.0.1 回环；另经 LAN IP 192.168.50.65 单路首帧 42.9 ms） |
| 主码流持续时长 | 5 路 `time_total` = **600.00 / 600.00 / 600.01 / 600.01 / 600.01 s**（全部以 curl 退出码 28 超时结束，即到点仍在收流，无提前断开） | 10 分钟无断流 | 通过 |
| 每路接收量 | 5 路 146,058,071–146,374,808 字节（≈24.3 KB/帧 × 10 fps × 600 s） | 持续出帧 | 通过 |
| 发送端相机采集 | `fps` 14.6（首采）→ 15.1–15.2 稳定；`frame_seq` 0→9152；全程 `err=None` | 无停滞 | 通过 |
| 发送端 CPU（本进程含节点 TLS 加密 + 5 路发送 + 相机采集编码） | 预热后 50 个采样：avg **0.183 核**、max 0.271 核 → 8 逻辑核口径 **2.3% avg / 3.4% max**（4 核口径 4.6% / 6.8%） | ≤ 25% | 通过 |
| 发送端工作集 | avg 23.0 MB、max 24.5 MB（62 个采样） | — | 记录 |
| 名额归还 | 5 路退出后 `watching` 归 0（测试断言通过） | 断开后归还名额 | 通过 |
| 节点停止 | `stop_ms=6` | < 1000 ms | 通过 |

- 多观看端复用同一编码帧：由代码结构保证——`handle_live` 每 100 ms 从 `camera.latest_frame_for_quality("main")` 取同一份最新采集帧写入各自 MJPEG 响应（编码在采集线程发生一次，观看线程不做二次编码）；5 路 10 分钟稳定收流且相机 fps 稳定 15.1–15.2（未因 5 路放大到 5×15 fps）可佐证复用生效。
- 单测回归：`cargo test --release --lib` → **97 passed / 0 failed / 5 ignored**（含新增 `clone_drop_does_not_stop_capture` 与新增 ignored 长稳测试）。

## 4 残余风险（不阻断本单，如实登记）

1. 观看端 5 路 curl 在本机以 127.0.0.1 接入；LAN IP 单路首帧另测 42.9 ms 亦为同机经局域网地址，**未覆盖跨设备 Wi-Fi 观看端**（首帧 37–57 ms 相对 2.0 s 预算余量 ≈35×，Wi-Fi RTT 量级为毫秒级，风险低）。
2. 发送端 CPU 为本进程 CPU 时间增量 / 墙钟时间 / 逻辑核数口径；宿主同期仍有其他负载，对其他进程的干扰未计入。
3. 真实 Android 观看端 UI 的端到端播放（解码/渲染）不在本测试范围。