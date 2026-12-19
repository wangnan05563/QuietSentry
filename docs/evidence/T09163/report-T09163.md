# T09163 PC 摄像头原生采集模块（pc_camera.rs）复验报告

日期：2026-12-19
环境：DESKTOP-G10O4NL / Windows（8 逻辑核）/ `HP HD Camera`（640×480 YUYV，内置摄像头）
提交：`6ca9ae3 fix(pc-camera): T09163 prewarm handle pool, 30fps request and 15Hz pacing for first-frame and preview fps`
　　　`4d87dab perf(pc-camera): T09163 encode directly from decoded frame buffer to avoid per-frame RGB clone`
前置：`69fd5c8 feat(pc-camera): implement native PC camera capture module (T09163)`（原实现）

## 1. 独立复核问题与根因定位

| 复核结论（2026-12-18） | 本轮定位根因（本机实测） | 修复 |
| --- | --- | --- |
| 首帧 1754/1792/1952/1975 ms，超过 ≤1.5s | `Camera::new`（Media Foundation 初始化 + 格式协商）裸测 0.69–1.81s，`open_stream` 0ms，首帧等待约 0.93s；初始化成本全落在「启用」动作上 | 新增进程级句柄池 `camera_pool`：只建 MF 会话不取流（指示灯不亮）的预热动作，`PcCameraPage` 挂载即调 `pc_camera_prewarm`；启用时复用句柄只做 `open_stream` + 首帧 |
| 预览 9.96–10.33 fps（请求 30fps 仍仅 10.67–11.00） | `open_camera` 请求 `YUYV 640×480@10fps`，驱动直接降到 10fps 档；本机实测 `Closest(30fps)` 时出流 29.3fps，release 下完整流水线（解码 + 镜像/缩放 + 双路 JPEG）~47ms/帧，可跑 30fps | 请求格式改为 `Closest(640×480 YUYV @30)`；预览节拍改为「截止时刻累加」的固定 15Hz（320×240 子码流同步产出），不随编码耗时漂移 |
| （复核未提）稳定性隐患 | nokhwa 0.10 在 Windows 直接 `drop(Camera)` 触发访问冲突 0xC0000005（裸进程复现 2/2） | 句柄池 `release` 只 `stop_stream` 不 drop：停流归还句柄供下次复用；池被占用时才放弃句柄（`mem::forget`） |

## 2. 修复改动点

- `D:\Code\QuietSentry\console\src-tauri\src\pc_camera.rs`
  - 新增 `camera_pool`（`prewarm` / `acquire` / `release`）与 `create_camera(30fps)`；`SendCamera` 包装以跨线程移交句柄（互斥锁保证独占）。
  - `PcCameraManager::prewarm()` 与 Tauri 命令 `pc_camera_prewarm`。
  - `capture_loop`：整轮采集结束走 `camera_pool::release`（替代隐式 drop / 线程内重启）；`fatal` 退出语义保持（连续 3 次取帧失败重开，重开 >2 次置 `E_CAM_DEVICE_LOST`）。
  - 预览节拍改为截止时刻累加固定 15Hz。
  - 默认（无镜像、1.0 变焦）直接借用 nokhwa 解码缓冲编码，去掉每帧 ~0.9MB 的 RGB 克隆与拷贝（降低长期运行工作集增长）。
  - 真机测试 `real_camera_smoke` 重写：断言预热后首帧 ≤1.5s、稳态 fps ≥10（实测 15+）、二次启用首帧、20 轮启停；新增 `real_camera_soak`（`QS_SOAK_MINUTES`，默认 2）。
- `D:\Code\QuietSentry\console\src-tauri\src\lib.rs`：注册 `pc_camera_prewarm`。
- `D:\Code\QuietSentry\console\src\monitor\pcCamera.ts`：新增 `prewarmPcCamera()`。
- `D:\Code\QuietSentry\console\src\monitor\ipcAllowlist.ts`：白名单加入 `pc_camera_prewarm`。
- `D:\Code\QuietSentry\console\src\pages\PcCameraPage.tsx`：选定设备后 `useEffect` 后台预热。

## 3. 验证（实测证据，release）

测试二进制：`D:\qs-target\release\deps\quietsentry_console_lib-dfa0d7152c0e061c.exe`（`cargo test --release --lib --no-run` + `cargo build --release` 均通过）

### 3.1 构建与单测

- `cargo test --release --lib`：**96 passed / 0 failed / 4 ignored**（release 测试二进制直接运行结果一致）。
- `cargo build --release`：`Finished release profile [optimized] target(s) in 3m 37s`，产物 `quietsentry-console.exe`（16,567,808 字节）。
- `console\node_modules\.bin\tsc.cmd --noEmit`：退出码 0。

### 3.2 真机冒烟 `pc_camera::tests::real_camera_smoke --ignored --nocapture`

两次运行：

| 指标 | 第 1 次 | 第 2 次 | 验收 |
| --- | --- | --- | --- |
| 预热耗时 `prewarm_ms` | 800 | 471 | —（不取流、指示灯不亮） |
| 授权后首帧 `first_frame_ms` | 655 | 517 | ≤ 1500 ms ✅ |
| 稳态帧率 `actual_fps` | 14.9（节拍修正前） | 15.2 | 10~15 fps 且 NFR ≥15 ✅ |
| 预览分辨率 / 码率 | 640×480 / 165 kbps | 640×480 / 150 kbps | 640×480 ✅ |
| 二次启用首帧（句柄池复用） | 2 ms | 2 ms | — |
| 连续启停 20 轮 | 全部通过，无崩溃 | 全部通过，无崩溃 | 无句柄泄漏/崩溃 ✅ |

说明：第 1 次运行的 14.9fps 是「睡眠补偿」节拍的漂移所致，随后把节拍改为截止时刻累加后第 2 次为 15.2fps，后续浸泡持续 15.1–15.4fps。第 1 次的 `prewarm_ms`/`first_frame_ms` 偏大与当时并行编译占用 CPU 有关。

### 3.3 资源增量（NFR-PCM-09：CPU ≤8%、内存 ≤30MB，4 核口径）

- CPU：2 分钟空载浸泡 23.91 CPU 秒 / 115 s 墙钟 = 0.21 核 = **5.2%（4 核口径）**；2 小时浸泡累计 1071.95 CPU 秒 / 7175 s 墙钟 = 0.149 核 = **3.7%（4 核口径，单核口径 14.9%）**。✅
- 内存：无摄像头样本进程峰值工作集 11.6 MB；2 小时浸泡工作集 15.2 → 37.4 MB，**相对基线增量 25.8 MB（≤30 MB ✅）**，全程缓慢线性增长、无突跳。
- 句柄：2 小时浸泡采样 240 次，句柄数 388–396、线程数 10–15 稳定，无泄漏。✅

### 3.4 2 小时连续浸泡 `pc_camera::tests::real_camera_soak --ignored --nocapture`（`QS_SOAK_MINUTES=120`）

- 第 1 次（2026-12-19 03:24–04:33 段）：前 70 分钟 fps 15.1–15.2，因机器中途休眠被打断（休眠期间相机降帧至 10.9、画面变暗码率降到 ~80kbps），不作为 2h 证据。
- 第 2 次（2026-12-19 18:45:31 → 20:45:35，`4d87dab` 去除每帧 RGB 克隆后；浸泡期间用 `SetThreadExecutionState` 临时阻止空闲休眠/熄屏）：**通过**，`finished in 7203.77s`，`test result: ok. 1 passed; 0 failed`，累计 109067 帧。

| 指标 | 结果 |
| --- | --- |
| 样本数（每 10s 一条） | 720 条，`err=None` 720/720（0 次错误码） |
| fps 均值 / 最小 / 最大 | 15.14 / 12.7（单次瞬时抖动）/ 15.6 |
| fps 分布 | 706/720 条 ≥15；<14 仅 2 条瞬时样本；按 15 分钟分段均值 15.09–15.20 |
| 工作集 | 15.2 → 37.4 MB（相对基线增量 25.8 MB） |
| 句柄 / 线程 | 388–396 / 10–15，全程平稳 |
| CPU | 1071.95 CPU 秒 / 7175 s = 0.149 核 = 3.7%（4 核口径） |
| 崩溃 / 停滞 | 0 崩溃；帧序号持续递增至 109067（平均 15.1 fps），无停滞 |
| 结束行为 | `manager.disable()` 正常停止，进程正常退出 |

原始记录随证据归档：`docs/evidence/T09163/soak-2h.log`（每 10s 一行 fps/seq/bitrate/err）、`docs/evidence/T09163/soak-2h-samples.csv`（每 30s 一行 CPU 秒/工作集/句柄/线程）。

## 4. 遗留说明

- 预热句柄只在进程退出时随进程回收（`camera_pool` 静态槽不 drop，规避 nokhwa drop 崩溃）；停流由 `stop_stream` 完成，相机指示灯熄灭，其它程序可正常占用摄像头（冒烟 20 轮启停验证）。
- 首帧 ≤1.5s 依赖进入「PC 摄像头」页后的预热（页面挂载即触发，早于用户点击启用）；若在页面挂载后 ~0.5s 内立刻点击启用，`enable` 会等待预热锁完成后再复用句柄，耗时仍在 1.5s 内（冒烟断言覆盖）。
- NFR-PCM-10（远程 5 路并发 10 分钟 / 局域网首帧 P95）、NFR-PCM-11（50 次启停）、NFR-PCM-12（USB/权限/休眠故障注入）、NFR-PCM-09 的「3 台摄像头 × 30 次」属真机矩阵，仍归 T07197 等真机任务/后续验证，不在本单冒烟范围。