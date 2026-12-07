# T08604 真实 Observation 流联调（PC 真机）

- 日期：2026-12-08
- 任务：T08604「接入真实 Observation 流并联调对话与叠层」（来源 T08564）
- 设备：SM-G9980 / Android 15，`https://192.168.1.239:8443`
- 结论：生产 App 已接入 `AiRuntime`；真实设备事件的缩略图可经 Rust 命令取回并进入 VLM 流水线，自动轮询实测产生 5 条 Observation；观察会出现在「最近判断」「实时叠层」与对话引用中。测试替身模型仅用于验证接线，不代表真实 VLM 准确率。

## 1. 实现摘要

| 文件 | 变更 |
| --- | --- |
| `console/src/ai/aiRuntime.ts`（新增） | 生产运行时：状态机联动、5 秒健康检查、事件提交、单并发排空、观察/告警回调、暂停时 `discard` 并审计 |
| `console/src/ai/modelConfig.ts`（新增） | 默认本地模型 `local-vlm`（`http://127.0.0.1:11434/v1`，`qwen2.5vl:3b`），localStorage 容错读写 |
| `console/src/ai/pipeline.ts` | `drain(shouldContinue)` 支持暂停时在两条事件之间停下；新增 `discard(reason)` 清队列并写审计 |
| `console/src/ai/workspaceData.ts` | `observations` 入参；`get_latest_observation`/实时画面/反馈改为引用真实 Observation |
| `console/src/ai/ui/AiWorkspace.tsx` | 透传 `observations`、`modelLabel`、`queued` |
| `console/src/App.tsx` | 实例化 `AiRuntime`，订阅观察；客户端轮询事件时经 `real_device_thumbnail` 取真机 JPEG 并 `submit`；对话与叠层接真实观察 |
| `console/src/realDeviceStore.ts` | 新增 `readRealDeviceThumbnail` |
| `console/src-tauri/src/real_device.rs` | `thumbnail_impl`（`GET /api/thumbnail?id=`，校验空响应/错误体/4MB 上限）+ `real_device_thumbnail` 命令 + 单测 |
| `console/src-tauri/src/lib.rs` | 注册 `real_device_thumbnail` |
| `console/src-tauri/tauri.conf.json` | `connect-src` 放行 `http://127.0.0.1:*`、`http://localhost:*`，否则本地模型 `fetch` 被 CSP 拦截 |

联调中发现并修复的真实缺陷：

1. **`fetch` 失去 Window 绑定**：`const fetchImpl = ... ?? fetch` 后直接调用，浏览器报 `Failed to execute 'fetch' on 'Window': Illegal invocation`。`aiRuntime` 健康检查与 `modelGateway` 均改为 `globalThis.fetch.bind(globalThis)`，并新增回归用例（`modelGateway.test.ts`，模拟未绑定的 fetch 会抛错）。
2. **CSP 拦截本地模型**：原 `connect-src` 仅 ipc/GitHub；已补 localhost/127.0.0.1 通配端口。
3. **测试替身缺 CORS**：补 `Access-Control-Allow-Origin: *`、`OPTIONS 204`，否则 WebView 自定义来源跨域预检失败。

## 2. 验证结果

### 2.1 自动化

| 命令 | 结果 |
| --- | --- |
| `cd console && npx tsc -b` | 通过 |
| `npx vitest run` | **48 文件 / 287 项通过**（原 272 + 新增 15） |
| `cd console/src-tauri && cargo test --lib` | **73 passed / 2 ignored / 0 failed** |

新增测试：`aiRuntime.test.ts` 6 项、`modelConfig.test.ts` 4 项、`workspaceData.test.ts` +2、`pipeline.test.ts` +2、`ui.test.tsx` +1、`modelGateway.test.ts` +1（fetch 绑定回归）。

最终安装包：`release/QuietSentry-Console-0.1.0-20261203.2-x64-setup.exe`，SHA256 `79B581FB75C70277A2726B1F1B6898BAC15F33B4F760B4848D508D07662869FE`，Authenticode 已签名，清单 commit `2ce414b`、`dirty=true`。冒烟启动窗口标题 `QuietSentry Console`、进程可响应；最终包内 `http://127.0.0.1:*` 存在、`--remote-debugging-port=9222` 与 `__qsAiRuntime` 均不存在。

### 2.2 真机接口

- `GET /api/events?limit=25`：返回事件 207/206/205/204/203…，`hasThumbnail:true`，`occurredAt` 分别为 `1796648446316` / `1796647040811` / `1796646828619`。
- `GET /api/thumbnail?id=207`：HTTP 200、JPEG 文件头 `FF D8 FF E0`；经 `real_device_thumbnail` 返回 base64 32,080 字节。
- 现场快照：`GET /api/snapshot` 当前为全黑（镜头被遮挡），设备端持续产生 sound 事件但无 `hasThumbnail`；因此本轮无法产生**新的** motion 事件。
- 值守状态：设备 `mode=guard`；为产生新事件曾点击设备端「开始值守」，但摄像头仍被遮挡，motion 帧无变化。

### 2.3 App 联调（测试构建）

为取得 DOM 级证据，使用与正式构建相同源码的 E2E 测试构建：`VITE_QS_E2E=1` 暴露 `window.__qsAiRuntime`/`__qsE2E` 测试开关，Tauri `additionalBrowserArgs` 临时开启 `--remote-debugging-port=9222`；**正式安装包不包含这些入口与调试端口**。

步骤与结果：

1. 侧栏进入「AI 值守」，摄像头显式选真机 `SM-G9980`（设备 id `1796646564645`），套用「门口提醒」模板并「保存并启用」。
2. 点「开启 AI 值守」→ 状态变为「值守中」；替身日志出现 `GET /v1/models 200`，模型标签显示「本地 · qwen2.5vl:3b」。
3. 取真实事件 207 缩略图并提交：`POST /v1/chat/completions`（4 帧、1ms）返回「门口有一名陌生人在门外停留」；「最近判断」显示 `urgent / 置信度 88% / 03:29:22`。
4. 事件 206、205 继续提交，叠层 10 秒内为 active：4 个「门口」框 + 「AI 正在理解画面」；超过 10 秒变 `ai-overlay-stale`，显示「超过 10 秒未更新，叠层已淡出」。
5. 对话输入「最近的分析结果是什么」：回复「最近一次判断（门口提醒，2026/12/8 03:32:23）：门口有一名陌生人在门外停留。置信度 88%，级别 urgent。模型 local-vlm。」并附 `event:205`、`observation:obs-205-v1` 引用 chip。

证据截图：

- `ai-observation-stale-2026-12-08.png`：状态「值守中」、模型标签、最近判断（真实摘要/置信度/时间）。
- `ai-overlay-active-2026-12-08.png`：4 个门口框、`AI 正在理解画面`、最近分析 03:32:23。
- `ai-overlay-stale-2026-12-08.png`：`ai-overlay-stale` + 「超过 10 秒未更新」。
- `ai-chat-refs-2026-12-08.png`：对话结论 + `event:205` / `observation:obs-205-v1`。
- `ai-auto-observation-2026-12-08.png`：自动轮询后的最近判断（03:53:43）。

### 2.4 自动轮询链路（App 自身代码）

1. 先点「开启 AI 值守」到「值守中」。
2. 测试构建通过 `__qsE2E.addShadowDevice()` 在设备列表增加一条同 host/port 的影子设备，使 `realDeviceKey` 变化，触发 App 的真实事件轮询 effect 重建（不是手工 `submit`）；随后移除影子设备，设备数恢复 5。
3. App 首轮 `readRealDeviceEvents` 取到真实事件 207/206/205/204/203，逐条经 `readRealDeviceThumbnail` 取 JPEG 并 `aiRuntime.submit`。
4. 替身日志连续出现 **5 条** `POST /v1/chat/completions`（03:53:42–03:53:43，scenes=门口提醒，images=4）；UI「最近判断」自动更新为 `03:53:43`、`urgent / 88%`，无需手工注入。

## 3. 诚实边界

- **摄像头被遮挡**：本轮没有产生新的真实 motion 事件；联调使用设备上已存在的真实事件 207/206/205 的缩略图与真实事件字段，经真实 Tauri 命令进入同一 `AiRuntime`/`AiPipeline`，不是伪造图片或伪造 Observation。
- **VLM 是测试替身**：`docs/evidence/t08604/stub-vlm-server.py` 按场景名返回固定 JSON，仅证明「真实帧 → 网关 → 校验 → Observation → UI/对话/叠层」接线；Qwen2.5-VL 的真实准确率、延迟与显存仍属 T08603/T08551/T08565 的缺口。
- **自动轮询路径已验证**：Camera 被遮挡，无法产生新的 motion 事件；通过测试构建的设备列表变更触发 App 自身轮询 effect 重建，真实事件经 `readRealDeviceThumbnail` → `submit` 自动产生 5 条 Observation。生产代码未引入测试开关；新事件的自然周期触发未在本轮复验（仅观察不建单）。
- **局域网模型端点**：CSP 仅放行 `localhost/127.0.0.1`；`192.168.x.x` 等局域网 VLM 端点仍需单独放行或改由 Rust 代发（仅观察，不派单）。

## 4. 复现要点

1. 启动本地 OpenAI 兼容模型：`python docs/evidence/t08604/stub-vlm-server.py <日志路径>`（默认监听 `127.0.0.1:11434`；或真实 Ollama + Qwen2.5-VL）。
2. `console` 安装包启动后，AI 值守 → 场景编辑器选真机 → 门口模板 → 保存并启用 → 开启 AI 值守。
3. 真机事件进入 Console 轮询后，App 调 `real_device_thumbnail(host, port, eventId)` 取 JPEG，转 data URL 后 `aiRuntime.submit`。
4. 观察写入 `ObservationStore`，`AiWorkspace` 显示最近判断；`OverlayLayer` 在 10 秒内 active、之后 stale；`ChatPanel` 的 `get_latest_observation` 返回同一观察与 refs。
