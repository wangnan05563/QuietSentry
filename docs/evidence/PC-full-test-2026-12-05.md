# PC 端全量测试记录（2026-12-05）

环境：Windows / Node（vite 6.4.6）/ Rust（dev + release），仓库 `D:\code\otherProjects\QuietSentry`。

## 1. 前端单测（vitest）

命令：`cd console && npm test -- --run`

结果：`24 passed (24)` 文件，`115 passed (115)` 用例，用时 67.87s。

## 2. Rust 单测（cargo test --lib）

命令：`cd console/src-tauri && cargo test --lib`（带 USTC 源与空代理覆盖）

结果：`69 passed; 0 failed; 1 ignored`，用时 3.81s。

覆盖：MJPEG 边界值跨 chunk、`quality=main|sub|auto` 校验、事件游标、传输层等。

## 3. 前端产物构建

命令：`cd console && npm run build`

结果：`✓ built in 2.13s`；`dist/assets/index-*.js` 244.67 kB（gzip 79.60 kB）。

## 4. Release 构建

命令：`cargo build --release`（dev 配置外的 release profile）

结果：`Finished release profile [optimized] target(s) in 2m 40s`；产物 `D:\code\build-cache\quietsentry-console\target\release\quietsentry-console.exe`（13,812,224 bytes，2026-12-05 05:36:17）。

启动 release exe 后窗口正常创建（标题 `QuietSentry Console`），WebView2 子进程正常拉起。

## 5. UI 五页冒烟（debug + CDP）

页面：监控 / 事件 / 设备 / 设置 / 在线更新。

结果：5 页均渲染，字符数 380–1796，`hasErrorBoundary=false`，`window.__errs=[]`（无 error / unhandledrejection）。

证据：见 T07155 相关截图与该次 CDP 输出（临时脚本已清理）。

## 6. 真机链路回归（本轮早些时候）

- 配对/状态/快照/停止原因：通过。
- 快照保存：生成 `SM-G9980-2026-12-5-04-50-22.jpg`。
- MJPEG 实时流：8–10.5 fps（子码流，修复 boundary 后）。
- 事件增量：真机事件带「真机」徽标，`since=max` 返回 0，重复拉取不重复。

## 缺口

- Release 版未单独用 CDP 复跑五页冒烟（release 构建未内置调试端口；debug + 同一份源码/bundle 已跑通）。
- 真机在测试后段 USB 物理掉线，`quality=auto` 真机复验与 2 小时长稳未完成，见 `T07154-usb-drop-2026-12-05.md`。
