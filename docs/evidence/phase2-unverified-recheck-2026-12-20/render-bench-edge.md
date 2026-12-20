# T09055 渲染性能实测证据（真实 Chromium 渲染引擎，2026-12-20）

- 宿主：`DESKTOP-G10O4NL`（Windows，8 逻辑核），与主应用同机；实测期间宿主 CPU 处于 80–95% 高负载（比空载更严苛）。
- 引擎：本机 **Microsoft Edge 159.0.4402.72**（与 WebView2 同源 Chromium 内核），`--headless=new` + CDP `Runtime.evaluate` 执行。无头模式并不代表 Tauri WebView2 窗口内与实时摄像头画面叠加的满场景。
- 被测代码：生产模块 `D:\Code\QuietSentry\console\src\monitor\renderPerf.ts`（esbuild 打包入口 `console\rbench-entry.ts`，临时文件，测完删除）——未做任何 mock/改写，页面真实加载并挂载 `canvas#chart`、`div#list`（`overflow-y:auto; height:440px`）。
- 复现方法：`esbuild rbench-entry.ts --bundle --format=iife --outfile=%TEMP%\rbench\bundle.js` → 本地静态服务加载 `index.html` → Edge headless `--remote-debugging-port=9233` → Node 22 以全局 `WebSocket` 连接 CDP，执行 `window.__runBench()` 取回 JSON。原始输出见同目录 `render-bench-edge-run1.json`、`run2.json`、`run3.json`（另有一次直接运行录得 scrollFps=59.73，未落盘）。

## 场景与口径

| 指标 | 场景 | 预算 |
| --- | --- | --- |
| 筛选耗时 `filterMs` | 5000 条 `LogRecord`，级别 `warn+error` + 关键词 `dropped`（命中 358 条）；预热 3 次后取 15 次中位数 | ≤ 200 ms（NFR-PCM-06） |
| 虚拟滚动 `scrollFps` | 5000 行 × 44 px 列表，rAF 驱动 181 帧（步进 600 px/帧）；每帧 `computeVirtualWindow` + 仅渲染可视窗口行；`computeScrollFps(frameTimestamps)` | ≥ 55 fps 且 `virtualized=true`（渲染行数 < 总数/5） |
| 图表重绘 `frameDurationsMs` | 1800 点（60 s 窗口）经 `buildChartGeometry` 投影后 `drawTelemetryChart(ctx, …)` 连续 60 帧，640×220 Canvas 2D 真实 `getContext('2d')` | P95 与 Max 均 ≤ 8 ms、Canvas 2D、60 s 窗口 30–1800 点（NFR-PCM-07） |

## 三次实测结果（原始 JSON 摘要）

| 运行 | filterMs | 命中 | chart P95 (ms) | chart Max (ms) | scrollFps | 渲染行数 | listVerdict.passed | chartVerdict.passed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| run1 | 0.4 | 358 | 0.40 | 1.20 | 55.20 | 18 / 5000 | true | true |
| run2 | 0.4 | 358 | 0.30 | 1.00 | 56.24 | 18 / 5000 | true | true |
| run3 | 0.4 | 358 | 0.40 | 1.00 | 56.90 | 18 / 5000 | true | true |
| （首次直跑） | 0.4 | 358 | 0.40 | 1.70 | 59.73 | 18 / 5000 | true | true |

- `listVerdict`：`filterPassed=true`、`scrollPassed=true`、`virtualized=true`、`passed=true`（三次一致）。
- `chartVerdict`：`framePassed=true`、`pointsInRange=true`、`rendererPassed=true`、`passed=true`（三次一致）。
- 浏览器：`Edg/159.0.4402.72`；UA 为 `HeadlessChrome/159.0.0.0 … Edg/159.0.0.0`。

## 结论与残余风险

- NFR-PCM-06：5000 条筛选 0.4 ms ≪ 200 ms；真引擎 rAF 滚动 55.2–59.7 fps ≥ 55 fps；虚拟滚动只渲染 18 行（可视 10 行 + overscan 8 行）。**达标**。
- NFR-PCM-07：1800 点 Canvas 2D 重绘 P95 0.3–0.4 ms、最差 1.0–1.7 ms ≪ 8 ms。**达标**。
- 残余风险（需知悉，不阻断本单）：
  1. 无头 Edge 的 rAF 不受真实窗口 vsync 合成器约束，且滚动帧率为「JS + 布局 + 局部 DOM 替换」成本；宿主处 80–95% 高负载时最低 55.2 fps，余量较窄（宿主空载下预期回到 ~60 fps）。
  2. 未覆盖 Tauri WebView2 窗口内「15 fps 摄像头画面解码 + 监控图表/日志同屏渲染」叠加满场景；若后续在真实窗口出现掉帧，优先排查 `PcCameraPage` 预览 `<video>` 合成与日志表格刷新频率。