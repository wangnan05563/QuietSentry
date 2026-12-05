# PC 端全量测试记录（2026-12-05）

环境：Windows / Node（vite 6.4.6）/ Rust（dev + release），仓库 `D:\code\otherProjects\QuietSentry`。

## 1. 前端单测（vitest）

命令：`cd console && npm test -- --run`

结果：`24 passed (24)` 文件，`115 passed (115)` 用例，用时 67.87s。

## 2. Rust 单测（cargo test --lib）

命令：`cd console/src-tauri && cargo test --lib`（带 USTC 源与空代理覆盖）

结果：`69 passed; 0 failed; 1 ignored`，用时 4.08s。

覆盖：MJPEG 边界值跨 chunk、`quality=main|sub|auto` 校验、事件游标、传输层等。

## 3. 前端产物构建

命令：`cd console && npm run build`

结果：`✓ built in 2.13s`；`dist/assets/index-*.js` 244.67 kB（gzip 79.60 kB）。

## 4. Release 构建

命令（修正后）：`cargo build --release --features tauri/custom-protocol`（必须启用 custom-protocol，否则 release 会加载 dev URL 并白屏）。

结果：`Finished release profile [optimized] target(s) in 4m 14s`；产物 `D:\code\build-cache\quietsentry-console\target\release\quietsentry-console.exe`（13,894,144 bytes，2026-12-05 12:12）。

> 05:36 的 13,812,224 bytes 产物是不带 custom-protocol 的旧构建，启动后窗口白屏；已在 12:12 重建并验证。

## 5. UI 五页冒烟（debug + CDP）

页面：监控 / 事件 / 设备 / 设置 / 在线更新。

结果：5 页均渲染，字符数 380–1796，`hasErrorBoundary=false`，`window.__errs=[]`（无 error / unhandledrejection）。

Release 追加验证：修复 custom-protocol 后，release 窗口正常渲染，监控页 `SM-G9980 · 真机实时 · MJPEG · 9.5 fps`，事件页真机事件可见（见 `Console-real-device-2026-12-05.md`）。另修复 curl 子进程弹黑窗缺陷。

## 6. 真机链路回归（本轮早些时候）

- 配对/状态/快照/停止原因：通过。
- 快照保存：生成 `SM-G9980-2026-12-5-04-50-22.jpg`。
- MJPEG 实时流：8–10.5 fps（子码流，修复 boundary 后）。
- 事件增量：真机事件带「真机」徽标，`since=max` 返回 0，重复拉取不重复。
- `quality=auto` 复验（12:01，thermal=0）：8 秒 80 帧，10 fps，1,576,472 bytes，见 `Console-real-device-2026-12-05.md`。

## 缺口

- 真机在 12:15 再次 USB 掉线；2 小时长稳与物理拔插 3 次仍未完成，T07154 保持 todo/缺环境。短时采样已终止，不冒充 2 小时结果。
