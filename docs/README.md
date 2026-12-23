# QuietSentry 文档索引

> 目的：把文档收敛为「稳定设计/方案」「未实现或待验收 PRD」「当前质量与发布状态」三类。
> 一次性的扫描、补测、走查、轮次报告不再新增独立编号，统一并入 `11-质量与验证记录.md` 或留在 Git 历史。

## 1 产品定义与 DEMO

| 文档 | 用途 |
| --- | --- |
| [`PRD-QuietSentry.md`](PRD-QuietSentry.md) | Android 产品需求文档（Markdown，产品边界与 FR/NFR 基线） |
| [`PRD-QuietSentry-PC.md`](PRD-QuietSentry-PC.md) | PC 控制台产品需求文档（Markdown，Windows 侧范围与验收基线） |
| [`PRD-QuietSentry-PC-DEMO.html`](PRD-QuietSentry-PC-DEMO.html) | PC PRD 的单文件离线可视化 DEMO |
| [`PRD-QuietSentry-AI-DEMO.html`](PRD-QuietSentry-AI-DEMO.html) | AI 增强 PRD 的单文件离线交互 DEMO（场景、对话、事件证据与配置；v0.2 与 PRD §17 评审修订同步） |
| [`../store/fgs-demo/`](../store/fgs-demo/) | camera 前台服务审核演示视频与封面（商店 DEMO 资产） |
| [`promo/`](promo/) | 朋友圈 / 社媒宣传图（`01`–`05`）与配套文案 `00-朋友圈文案.md`，`_src/` 为可重渲染的 HTML 源 |

## 2 稳定文档

| 文档 | 用途 |
| --- | --- |
| [`02-交互与视觉设计.md`](02-交互与视觉设计.md) | 信息架构、关键界面、设计 token、黑屏手势、断点规则 |
| [`03-技术方案与架构设计.md`](03-技术方案与架构设计.md) | 分层架构、采集/编码/连接/保活方案与关键取舍 |
| [`04-合规与商店审核材料.md`](04-合规与商店审核材料.md) | 首次确认、权限、Data Safety、FGS 声明与审核答复 |
| [`05-兼容性与稳定性验证矩阵.md`](05-兼容性与稳定性验证矩阵.md) | 真机/模拟器矩阵、D3/D4/D7、7 天稳定性口径 |
| [`06-发布与商店提交清单.md`](06-发布与商店提交清单.md) | 当前版本构建、商店素材、提交检查单与上线阻塞 |
| [`07-UI优化设计基线.md`](07-UI优化设计基线.md) | 已落地的 UI 方案与验收口径，保留为设计基线 |
| [`09-构建产物与release目录.md`](09-构建产物与release目录.md) | `release/` 目录约定、构建脚本与产物布局 |
| [`10-基础组件规范.md`](10-基础组件规范.md) | 颜色/尺寸 token、基础组件与无障碍规范 |
| [`12-Tauri构建缓存换机手册.md`](12-Tauri构建缓存换机手册.md) | NSIS 缓存目录、镜像下载、SHA-256 校验与换机恢复 |
| [`13-AI监控GitHub调研.md`](13-AI监控GitHub调研.md) | 7 个 GitHub AI 监控项目的架构、交互与取舍依据（2026-12-06） |
| [`evidence/t06349-brand/quietsentry-brand.json`](evidence/t06349-brand/quietsentry-brand.json) | 品牌 token 包（颜色/字号/圆角/组件语义，供外部设计或皮肤复用） |

## 3 未实现 / 待验收 PRD

| 文档 | 用途 |
| --- | --- |
| [`08-体验与UI优化PRD.md`](08-体验与UI优化PRD.md) | 当前体验需求、竞品依据与下一轮验收指标 |
| [`14-AI增强PRD.md`](14-AI增强PRD.md) | AI 值守 P0/P1 范围、14 条 FR、规则 DSL、对话白名单、Console 架构与验收口径（v0.2 评审稿，含首轮全面评审修订） |
| [`16-PC端监控PRD.md`](16-PC端监控PRD.md) | 三期 PC 端连接监控 PRD（v1.3 对齐仓库实现口径，T09025/T09027/T09169）：全面评审结论与 v1.1/v1.2/v1.3 修订记录、竞品与技术调研、Rust 运行时/TS 逻辑层/React 页面职责边界、架构、异常处理、P0/P1/P2 功能（含 PC 摄像头本机监控与安卓/PC 远程接入契约：身份/TLS 指纹、扫码配对、遮罩与变焦口径对齐）、UI/UX 规范、NFR、TC-01~34 测试用例、Demo 元素映射与附录 C 遗漏开发清单（T09161~T09169） |
| [`PRD-QuietSentry-PC-MONITOR-DEMO.html`](PRD-QuietSentry-PC-MONITOR-DEMO.html) | 16 号 PRD 配套的单文件离线交互 Demo（总览 / 连接监控 / PC 摄像头 / 日志中心 / 设备详情抽屉，无外部 CDN；含本机摄像头预览与浏览器真实摄像头授权回落、节点服务/配对二维码/双指纹/观看端模拟接入、远程变焦（含越界拒绝）与暂停、遮罩黑帧语义，JS 模拟数据波动与状态切换） |

> 真正的未实现/待验收项，以 [`11-质量与验证记录.md`](11-质量与验证记录.md) §7 与 `docs/05` §1.1 为准。

## 4 当前状态与质量

| 文档 | 用途 |
| --- | --- |
| [`11-质量与验证记录.md`](11-质量与验证记录.md) | 当前版本、质量门禁、构建发布、真机矩阵、证据入口与阻塞项 |

## 5 证据目录（按任务号归档）

只保留可复核的结论与最小证据；采样过程件（被中断轮次、临时日志、重复截图）随任务收口清理，原始数据在 `verify-output/` 或 Git 历史。

| 任务 | 入口 | 内容 |
| --- | --- | --- |
| T07025 | [`evidence/t07025/report-usb-link-2026-12-04.md`](evidence/t07025/report-usb-link-2026-12-04.md) | USB 调试 PC 端监控安卓全链路联调 |
| T07048 | [`evidence/t07048/report-console-real-2026-12-04.md`](evidence/t07048/report-console-real-2026-12-04.md) | Console 接入 USB/MJPEG 真机监控链路 |
| T07154 | [`evidence/t07154/report-1080p-heat-stop-2026-12-05.md`](evidence/t07154/report-1080p-heat-stop-2026-12-05.md)、[`report-720p-quality-soak-2026-12-05.md`](evidence/t07154/report-720p-quality-soak-2026-12-05.md)、[`report-wifi-reconnect-2026-12-05.md`](evidence/t07154/report-wifi-reconnect-2026-12-05.md) | 2h 长稳（1080p 热停 / 720p 通过）、画质档位、Wi-Fi 断开重连 |
| T07155 | [`evidence/t07155/report-console-real-device-2026-12-05.md`](evidence/t07155/report-console-real-device-2026-12-05.md)、[`report-480p-live-2026-12-06.md`](evidence/t07155/report-480p-live-2026-12-06.md) | Console MJPEG 拉流、白屏与黑窗修复、480p 录制/直播/并发/慢读回收、2h 长稳 |
| T07197 | [`evidence/t07197/report-auto-degrade-2026-12-05.md`](evidence/t07197/report-auto-degrade-2026-12-05.md) | `quality=auto` 复验与三路并发送检 |
| T07198 | [`evidence/t07198/report-connection-leak-2026-12-05.md`](evidence/t07198/report-connection-leak-2026-12-05.md) | 8443 连接泄漏与线程池耗尽修复 |
| T06928 | [`evidence/t06928/report-accept-loop-2026-12-07.md`](evidence/t06928/report-accept-loop-2026-12-07.md) | accept 循环瞬态断连重试：200 次 RST + Wi-Fi 3/3 恢复 |
| T06931 | [`evidence/t06931/report-quality-comparison-2026-12-07.md`](evidence/t06931/report-quality-comparison-2026-12-07.md) | 1080p/720p 值守 CPU、温度、存储 10 分钟对比 |
| T09028 | [`evidence/t09028/report-blocker-2026-12-18.md`](evidence/t09028/report-blocker-2026-12-18.md)、[`report-real-2026-12-24.md`](evidence/t09028/report-real-2026-12-24.md) | 三期连接监控异常链路真机联调：阻塞记录 + 2026-12-24 真机实测（配对短指纹补全/在线波动判定/退避 0.5–8s 满 10 次转 30s/离线/62s 自动恢复）与未实测项清单 |
| T09027 | [`evidence/t09027/report-review-2026-12-18.md`](evidence/t09027/report-review-2026-12-18.md)、[`img-demo-overview-chrome-2026-12-18.png`](evidence/t09027/img-demo-overview-chrome-2026-12-18.png)、[`img-demo-overview-edge-2026-12-18.png`](evidence/t09027/img-demo-overview-edge-2026-12-18.png) | 16 号 PRD 与单文件 Demo 内部评审及 Chrome/Edge 走查（四视图/日志/抽屉/模拟断网） |
| T08569 | [`evidence/t08569/report-ai-functional-2026-12-18.md`](evidence/t08569/report-ai-functional-2026-12-18.md) | 三期 AI 功能验收复测（离线 AI 287 项、全量 Console 548 项、真实云 VLM 单帧/5 路/2 路并发与 P95 风险） |
| T09168 | [`evidence/T09168/report-T09168.md`](evidence/T09168/report-T09168.md) | 三期 PC 监控 NFR 模块运行期接线证据与环境缺口登记（24h soak、冷启动、真机启停/远程观看待补测） |

## 6 文档维护规则

1. **稳定设计/方案**只修改原文件，不按日期复制新版本。
2. **一次性质检/扫描/轮次报告**只把结论、证据路径和阻塞项并入 `11`，不再新增编号。
3. **未实现 PRD** 在实现后先更新状态，再决定是否移出 `docs/`；不保留“已完成但仍叫待办”的文档。
4. 新增文档必须在本索引登记；未登记的过程稿不进入版本库。
5. **命名**：编号文档用 `NN-中文标题.md`；证据按 `evidence/t####/` 归档，文件名为 `report-主题-YYYY-MM-DD.md`、`data-主题-YYYY-MM-DD.csv`、`log-主题-YYYY-MM-DD.log`、`img-主题-YYYY-MM-DD.png`，主题用英文小写短横线连接。
6. 被中断或作废的采样轮次不长期保留；需要引用时只在结论文档里留一行说明，不提交原始 CSV/日志。
