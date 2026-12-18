# AI-FR-14 只读 API / 插件（P2）计划

日期：2026-12-08 · 状态：P2 范围外，仅计划，不进入 QuietSentry 三期 P0 实现 · 关联需求：AI-FR-14

## 1. 决策

AI-FR-14 是 PRD §7 的 P2 能力：让技术用户把 AI 观察接入 Home Assistant / 自建系统。三期验收以 P0 的本地值守、真实事件回看与 VLM/LLM 链路为主，本期不扩实现；本计划只登记范围、边界、阶段与验收口径，避免需求矩阵出现无计划、无待办的孤儿条目。

## 2. 范围

只读资源：

- `GET /api/ai/events`：按时间/类型/设备筛选事件，返回事件摘要与详情链接，不返回原始帧路径。
- `GET /api/ai/observations`：AI 观察结果、置信度、场景与证据帧引用（引用走既有受权快照接口，不暴露本地路径）。
- `GET /api/ai/scenes`、`GET /api/ai/devices`：场景配置与设备状态只读视图。
- `GET /api/ai/audit`：本 token 的调用审计；仅 Owner 可看全量。

非目标：

- 不提供写操作、设备控制、shell、文件系统、原始帧下载或跨局域网代理。
- 不替代现有 Console 的配对/角色体系；API token 与设备配对令牌分离。
- 不开放公网；仅局域网/自组网，默认关闭。

## 3. 安全与交互约束

- 设置页「本地 API」默认关闭；开启需二次确认，生成 token 时只显示一次。
- token 只存哈希，支持按 token 撤销、按指纹撤销与一键全撤销；401 未授权、403 越权写、429 限流。
- 只读 token 不能写；写操作（创建场景/反馈）如未来开放，必须单独授权并二次确认。
- 每 token 限流（建议 60 req/min，突发 10），调用写审计：时间、token 指纹、路径、状态码、耗时；不记原图与密钥。
- 所有接口只返回事件/观察/场景/设备的结构化字段；证据帧通过既有受权接口读取。

## 4. 阶段与工期

| 阶段 | 工作项 | 工期 | 产出 |
| --- | --- | --- | --- |
| P2-1 | API 契约、Token 模型、限流与审计设计 | 3 人日 | OpenAPI 草案、token 表结构、错误码表 |
| P2-2 | 只读 endpoint 与设置页开关 | 5 人日 | 本地 API 服务、token 管理 UI、默认关闭 |
| P2-3 | Home Assistant / Webhook 适配与验收 | 2 人日 | 适配说明、端到端样例、验收记录 |

合计 10 人日，建议下一阶段（2027-Q1）排期；依赖：P0 的 Observation 数据结构与真实 VLM 链路稳定。

## 5. 验收

- 默认关闭；开启需确认；关闭后所有 token 立即失效。
- 只读 token 对四类资源返回 200；对任何写路径返回 403；无 token 返回 401；超限返回 429。
- 审计包含调用时间、token 指纹、路径、状态码、耗时，不含原图/密钥/token 明文。
- 抓包确认请求只在局域网内，无外部地址；token 撤销后 1 秒内生效。
- Home Assistant 或自建系统能读取一条真实 Observation 并展示场景/置信度，不接触原始帧路径。

## 6. MTask 关联

- 计划条目：`P2-AI-FR-14 只读 API/插件计划`
- 需求：`AI-FR-14 只读 API / 插件`（P2，todo）
- 本计划不改变三期 P0 范围；P2 实现启动时再拆实现/联调/验收待办。

---

## 7. 实施记录（T09077，2026-12-18）

- 核心实现：`console/src/ai/localApi.ts` 提供宿主无关的只读请求处理器 `LocalReadonlyApi.handle(request, resources)`：默认关闭、开启二次确认、关闭撤销全部 token；token 只持久化 SHA-256 哈希与 12 位指纹，明文仅生成时返回一次；支持按 id/指纹/一键撤销；每 token 令牌桶 60 次/分钟、突发 10，超限 429 + Retry-After；仅允许回环/RFC1918/链路本地/CGNAT(Tailscale)/私有 IPv6/内网主机名；只接受 GET/HEAD，写操作一律 403；事件/观察/场景/设备均白名单脱敏（剔除 snapshotDataUrl、clipPath、evidenceFrames[].ref、路径与密钥字段）；调用写审计（时间、指纹、方法、路径、状态、耗时、原因）。
- 设置页：`console/src/ai/ui/AiLocalApiSettings.tsx` 接入 SettingsPage/App，支持开启二次确认、token 一次展示/复制/撤销/一键撤销、调用审计查看与 Home Assistant 文档。
- 插件适配：`buildWebhookPayload` 输出结构化观察摘要与 `evidence://` 引用，不含本地路径或图片数据。
- 测试：`console/src/ai/localApi.test.ts` 9 用例覆盖默认关闭/二次确认/关闭失效、token 哈希持久化、局域网校验、401/撤销、只读脱敏、写 403、429 限流、审计范围与 Webhook 脱敏。
- 边界说明：当前实现为请求处理器与设置页；真实 TCP 监听/端口绑定由桌面宿主运行时适配，尚未在本机 Tauri 进程做端到端抓包验收。
