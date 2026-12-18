# QuietSentry 三期 AI 功能验收复测（2026-12-18）

## 结论

本轮在 `DESKTOP-G10O4NL` 对三期 AI 功能做回归与真实云复测：

- 离线 AI 单测与全量 Console 单测全部通过，`tsc -b` 0 错误。
- 真实云 `agnes-3.0-flash` 单帧结构化复核通过，返回 Schema v2 字段并通过 `validateObservation`。
- 真实云 5 路 × 3 轮（15/15 入库）与单 Console 2 路并发 × 3 轮（6/6 入库）均无丢失、队列归零。
- 但云侧延迟波动明显：5 路 P95 13132ms、2 路 P95 25554ms，均超出 12s 冒烟预算，也不能稳定满足 NFR-02（P95≤8s）。因此本轮只确认功能与非丢失通过，**不把性能验收标为通过**。

`T08569` 仍缺 §12.3 的 150 条标注金标集与外部渗透报告；`T08567` 仍缺 24h 长稳与本地 VLM/GPU 资源阈值。两项保持 `todo`，不标 `verified`。

## 环境

- 主机：`DESKTOP-G10O4NL`，Windows，Node `v22.23.2`
- 模型：Agnes `agnes-3.0-flash`
- 端点：`https://apihub.agnes-ai.cn/v1`
- 密钥：仅通过进程环境变量 `AGNES_API_KEY` 注入，未写入仓库或证据
- 证据帧：`docs/evidence/t08603/device-camera-frame-2026-12-08.jpg`（历史真机 720×1280 暗光帧）

## 实测结果

### 1. AI 离线单测

命令：`node .\node_modules\vitest\vitest.mjs run src/ai --reporter=basic`

- 结果：**43 个文件通过 / 3 个跳过（46）**；**287 项通过 / 4 项跳过（291）**。
- 跳过项为需要 `AGNES_API_KEY` 的 live 用例（`cloud-live`、`perf-live`、`perf-soak`）。

### 2. 全量 Console 回归与类型检查

命令：`node .\node_modules\vitest\vitest.mjs run --reporter=basic`；`node .\node_modules\typescript\bin\tsc -b`

- 结果：**93 个文件通过 / 3 个跳过（96）**；**548 项通过 / 4 项跳过（552）**。
- `tsc -b` 退出码 0。
- 仅有 `overlay.test.tsx` 的 React `createRoot` 重复挂载测试警告，不影响断言结果。

### 3. 真实云单帧复核

命令：`AGNES_API_KEY=<key> node .\node_modules\vitest\vitest.mjs run src/ai/cloud-live.test.ts --reporter=verbose`

- 未授权路径：0 次网络请求（断言通过）。
- 授权路径：请求 `https://apihub.agnes-ai.cn/v1/chat/completions` 1 次。
- 延迟 `1813ms`，成本 `0.00212`，模型标识 `cloud-agnes`。
- 返回字段：`subject/action/risk=info/summary/labels=[]/confidence=0.15/evidence=[0,1]/uncertain_reason/boxes=[]`。
- 通过 `validateObservation` 校验，`schemaVersion=ai_observation_v2`。
- 该帧为暗光无人杂物间，模型返回低置信度与空标签，符合“不确定”分支预期。

### 4. 真实云 5 路 / 2 路并发冒烟

命令：`AGNES_API_KEY=<key> node .\node_modules\vitest\vitest.mjs run src/ai/perf-live.test.ts --reporter=verbose`

| 场景 | 入库 | 队列 | P50 | P95 | 最大 | wall | CPU | RSS | 12s 冒烟预算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5 台摄像头 × 3 轮 | 15/15 | 0 | 4072ms | 13132ms | 13132ms | 27511ms | 1.1% | 70.6→71.7MB | 未达标 |
| 2 路并发 × 3 轮 | 6/6 | 0 | 8525ms | 25554ms | 25554ms | 37268ms | 0.2% | 71.8→73.5MB | 未达标 |

- 5 路结果严重度分布：`info=14`、`urgent=1`。
- 两条用例的入库数量、队列归零、模型标识与 `stored` 状态断言均通过；`p95BudgetOk=false` 只记录未硬断言。
- 观测结论：云端延迟波动与限流仍是主要风险，功能链路通过不等于 NFR-02 性能达标。

### 5. 三期 AI 派生功能回归映射

以下最近实现的三期 AI 能力均在上述 AI 全量单测中执行并通过：

| 任务 | 能力 | 回归测试文件 |
| --- | --- | --- |
| T09065 | 观察与反馈本地持久化、事件关联与级联清理 | `persistence.test.ts` |
| T09066 | 云端上传前按 FramePlan 裁剪缩放与人脸模糊 | `frameProcessor.test.ts` |
| T09067 | AI 告警通知/声音、角色分级与免打扰 | `alerting.test.ts` |
| T09068 | 实时 AI 叠层与模型框校验 | `overlayMonitor.test.tsx`、`ui/overlay.test.tsx` |
| T09069 | AI 隐私状态动态文案与首次开启引导 | `privacyStatus.test.ts`、`ui/quickStatus.test.tsx` |
| T09070 | 场景灵敏度/冷却/仅充电/多边形与版本回滚 | `sceneConfig.test.ts`、`ui/sceneEditor.test.tsx` |
| T09071 | 统一 VLM Schema v2 与 PRD 字段映射 | `schemaV2.test.ts`、`cloud-live.test.ts` |
| T09072 | 每日/每月云预算、超限通知与用量/健康展示 | `budget.test.ts`、`ui/modelSettings.test.tsx` |
| T09073 | 每日摘要定时与证据项 | `dailySummary.test.ts` |
| T09074 | 单摄像头串行队列、urgent 优先与离线回填 | `multiCamera.test.ts`、`aiRuntime.test.ts`、`pipeline.test.ts` |
| T09075 | 作业陪伴在座统计与语音提醒 | `homeworkCompanion.test.ts` |
| T09076 | 老人/宠物/厨房/徘徊模板与能力边界 | `sceneTemplates.test.ts` |
| T09077 | 只读本地 API、令牌/审计设置与 webhook | `localApi.test.ts` |

## 未完成与结论边界

1. §12.3 的 150 条标注金标集（宝宝/作业/门口各 50 条）仍缺失，`T08551` 不能产出 Precision/Recall，`T08569` 不能完成全量模型验收。
2. 24h 长稳与本地 VLM/GPU 空闲≤5%、峰值≤30% 资源阈值未测；云模型当前 P95 未达标，`T08567` 保持待办。
3. 第三方外部渗透报告未出，`T08605` 保持待办。
4. `T09028` 仍受限于无 Android 真机连接。
5. 本轮未发现需要改代码的功能性失败；唯一测试噪音为 `overlay.test.tsx` 的测试挂载警告，不影响产品功能结论。