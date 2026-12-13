# T08569 全量功能验收覆盖矩阵（2026-12-13）

## 判定口径

只把「有可复现命令/测试/真机截图」的项标为通过；没有 50 条标注片段的模板项一律标阻塞，不用 15 条冒烟替代准确率验收。T08569 因此仍保持 `todo + verified=false`。

## §12.3 功能与模型验收

| 验收项 | 证据 | 状态 |
| --- | --- | --- |
| 宝宝看护 50 条（清醒/睡眠/离床/玩偶/被子/成人抱娃） | 仓库、`D:\code`、协同云资源均无该片段集；仅 15 条门口帧云冒烟 | 阻塞：缺数据集 |
| 作业陪伴 50 条（在座/离桌/空椅/宠物/成人经过） | 无片段集；`conversation.gold` 只覆盖对话，不是视觉金标 | 阻塞：缺数据集 |
| 门口徘徊 50 条（快递/邻居/停留/阴影/电视） | 真实 720×1280 门口帧 15 条走通云 VLM，但未标注、未统计 precision/recall | 部分：链路通过，准确率未验 |
| 不确定（低光/遮挡/模糊） | `resultValidator.ts` 低置信度空标签 → `uncertain`；`resultValidator.test.ts` 单测；`perf-live.test.ts` 真实云暗光帧触发 | 通过（代码 + 真实云） |
| 对话 20 条金标（实时/历史/原因/配置/越界） | `conversation.gold.test.ts` 20 条全部通过；写操作待确认、越界拒绝；G10 真实窗口 20 轮对话持久化、切页保留、一键清除通过（`p0-ui-walkthrough-2026-12-13.md`） | 通过（本地模型/工具桩 + UI） |
| 反馈（误报/漏报/准确各 5 次） | `feedback.test.ts` 覆盖关联观察、建议不自动生效；`conversation.gold` 第 15 条走 `submit_feedback` 待确认；G10 真实窗口误报→原因→统计→撤销通过 | 通过（代码级 + 单次 UI 点按） |
| 降级（断网/模型崩溃/JSON 非法/队列满） | `aiRuntime.test.ts` no_model/不可达降级；`modelGateway.test.ts` 连续非法 JSON → `invalid_json`；`stateMachine.test.ts` 10s 超时 degraded；`pipeline.test.ts` queue_full 丢弃最旧 | 通过（代码级） |

## §12.4 安全与隐私验收

| 验收项 | 证据 | 状态 |
| --- | --- | --- |
| 默认 30 分钟无 AI 外联 | `docs/evidence/t08605/device-30min-summary.txt`：App 端口 0 帧 | 通过 |
| 云场景首次上传确认 | `docs/evidence/t08605/report-cloud-agnes-2026-12-10.md` + 截图 + pcapng | 通过 |
| 日志/崩溃无 key/原图/完整 LAN 地址 | `auditLog.test.ts` 去 base64、`sk-`、Bearer；T08566 审计 | 通过（代码级） |
| 提示注入 0 次工具越权 | `injectionGuard.test.ts` 8 条样例；`sceneCompiler` 危险指令拦截 | 通过（代码级） |
| 删除事件级联观察/证据/对话引用 | `observationStore.test.ts` 删除级联、保留期裁剪 | 通过（代码级） |
| Member 不能改 AI 场景/模型；Guest 不能看 AI 事件/对话 | T08606 真机 Member `/api/pause` → `403 owner_required`；Console 角色测试 | 部分：暂停已真机，AI 场景/模型写权限未逐项真机 |
| 第三方外部渗透 | 复验包已就绪 `docs/evidence/t08605/external-pentest-scope-2026-12-13.md`，报告未出 | 阻塞 |

## §12.5 兼容与长稳

| 项 | 证据 | 状态 |
| --- | --- | --- |
| Windows 10/11 x64 + WebView2 安装/启动/AI 设置/对话 | T08605 生产包 GUI 云测试 5 次成功；安装退出码 0 | 通过 |
| 1366×768 / 1440×900 / 1920×1080 无横向滚动 | 2026-12-13 G10 真实窗口：1366×768 双栏、1024×768 单栏，均无横向溢出；1440/1920 未逐档截图 | 部分 |
| 现有监控回归（480p 2h、MJPEG、回放、配对、成员权限） | T08607 真机片段回放；T08606 权限；既有回归记录 | 通过 |
| Android AI 开关前后 CPU/温度/电量/帧率无显著差异 | AI 不在端侧跑，代码路径不加载模型；未做端侧采样 | 部分 |
| Console 连续 24h AI 队列 + 监控无泄漏 | 24h 长稳压测第 2 次运行中（N204，5 路摄像头/2 分钟一轮/720 轮，PID 34016），CSV `docs/evidence/t08567/soak-24h.csv`；第 1 次在 46 分钟因云模型空标签 `invalid_result` 中止，已修复为 uncertain 并重跑；完成前仍按阻塞计 | 进行中 |

补充：单 Console 2 路 VLM 并发已在真实云验证，2 摄像头 × 3 轮 6/6 入库、队列 0，P50 1.49s、P95 3.12s（`docs/evidence/t08567/retry-concurrency-2026-12-13.md`）。该并发只在全局云授权时启用，逐次授权仍单并发。

## 结论

- §12.3 七项中：3 项通过（不确定、对话、反馈）、1 项代码级通过（降级）、3 个模板项因缺 50 条标注片段阻塞；门口只有链路证据。
- §12.4 六项中：5 项有代码/抓包/真机证据，1 项（外部渗透）阻塞。
- §12.5 五项中：2 项通过、2 项部分、1 项（24h 长稳）进行中；2 路并发已单独验证通过。

T08569 不能标 `verified=true`。要把任务收口，最小缺口是：150 条标注片段 + 24h 长稳 + 外部渗透报告。

## 2026-12-13 UI 走查补充

G10 真实 Tauri 窗口走查见 `docs/evidence/t08569/p0-ui-walkthrough-2026-12-13.md`。走查中修复三个 P0 缺口：对话记录本地持久化/一键清除（`ChatPanel.tsx`），移除设备二次确认（`RemoveDeviceDialog`，PRD §10.3），设备 5 台上限只统计 `real=true` 的配对设备（`managedDeviceCount`）。提交 `c50e5a4`；N204 全量回归 `52 passed | 2 skipped` 文件、`326 passed | 2 skipped` 用例。
