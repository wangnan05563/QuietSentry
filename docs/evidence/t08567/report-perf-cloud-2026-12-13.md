# T08567 真实云 VLM 五路事件性能冒烟（2026-12-13）

## 结论

本次在 Windows 实机用真实云模型（Agnes `agnes-3.0-flash`）跑了 5 台摄像头 × 3 轮事件，验证了「事件 → 观察 → 入库」的真实链路，并修掉一个会让低置信度画面整条失败的校验缺陷。但云侧 P95 延迟不稳定：5 次有效运行中 2 次 P95 达标（9.3s / 9.6s）、1 次 P95 13.3s 超 12s 预算、2 次在 90s 内没有产出任何观察。**T08567 仍不满足「24h 长稳 + 资源阈值」的完成定义，保持待办。**

## 环境

- 主机：`DESKTOP-N204S3J`，Windows 11，Node `v22.23.2`
- 模型：Agnes 云 VLM `agnes-3.0-flash`，端点 `https://apihub.agnes-ai.com/v1`
- 网络：系统代理 `127.0.0.1:10808`，Node `--use-env-proxy`
- 证据帧：`docs/evidence/t08603/device-camera-frame-2026-12-08.jpg`（真机 720×1280 暗光门口帧）
- 测试：`console/src/ai/perf-live.test.ts`（无 `AGNES_API_KEY` 时 skip）

## 方法

- 5 个门口场景（`cam-1`…`cam-5`），每轮每摄像头提交 1 条 `human` 事件，共 3 轮 15 条。
- `AiRuntime` 使用生产 `ModelGateway` + `VlmEngine`，`autoApproveCloud=true`，逐条串行排空队列。
- 以「提交事件 → onObservation 回调」计延迟；记录 P50/P95、队列长度、RSS、严重级分布。
- 运行命令：

```powershell
cd D:\Code\QuietSentry\console
$env:AGNES_API_KEY='...'
$env:HTTPS_PROXY='http://127.0.0.1:10808'
$env:HTTP_PROXY='http://127.0.0.1:10808'
$env:NODE_OPTIONS='--use-env-proxy'
npx vitest run src/ai/perf-live.test.ts
```

## 结果

| 运行 | 入库 | P50 | P95 | 队列 | RSS | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A | 15/15 | 4374 ms | 9296 ms | 0 | 78.4→76.8 MB | P95 达标；14 info + 1 urgent |
| B | 15/15 | 3239 ms | 9627 ms | 0 | 78.2→77.7 MB | P95 达标 |
| C | 15/15 | 3723 ms | 13305 ms | 0 | 78.6→78.2 MB | P95 超 12s |
| D | 0/15 | — | — | — | — | 90s 无观察（等待超时） |
| E | 0/15 | — | — | — | — | 96s 无观察（等待超时） |

- 成功运行的延迟样本覆盖 `0.9s–13.3s`；P50 在 `3.2–4.4s`，P95 在 `9.3–13.3s`。
- 5 路事件全部入库时，`queueSize=0`，说明 15 条事件被逐条处理完；未出现 urgent 丢失。
- RSS 在 15 条事件后未增长（78.4→76.8 MB），但样本仅 20 余秒，不能替代 24h 长稳。
- 失败运行的审计尚未定位到具体云错误（`T08567_AUDIT` 已加入测试，下一次可输出）；从时间上看与连续 3 轮快速打满云调用后的上游限流/超时相符，尚不能排除网络代理波动。

## 本轮修复

`console/src/ai/resultValidator.ts`：低置信度（`confidence < uncertainBelow`）时允许 `labels: []`，落成 `uncertain` 观察；高置信度仍拒绝空标签。此前云模型对暗光帧返回 `labels: []`，流水线会报「labels 不能为空」而整条失败，无法展示 PRD §12.3 要求的「不确定」状态。

- 新增单测：`低置信度无标签 → uncertain，不因 labels 为空丢弃观察`。
- `npx tsc -b`：0 错误。
- `npx vitest run`：51 文件通过 / 2 skip，317 项通过 / 2 skip。

## 未完成

1. 24h 连续队列 + 监控长稳未做（本轮最长 25s）。
2. CPU/GPU 资源阈值未测：本轮走云模型，本机无 GPU 负载；空闲 CPU ≤5%、单任务峰值 ≤30% 需在本地 VLM 场景采样。
3. 「单 Console 同时 2 个 VLM 任务」未验证：当前 `AiRuntime.pump` 是单并发串行排空；5 路事件是排队处理，不是并行 2 路。
4. 云侧 5 次运行 2 次超时，需补重试/退避策略或确认供应商限流口径。

## 证据文件

- `perf-cloud-2026-12-13.txt`（首次通过运行）
- `perf-cloud-run1-2026-12-13.txt`（超时）
- `perf-cloud-run2-2026-12-13.txt`（超时）
- `perf-cloud-run3-2026-12-13.txt`（通过）
- 代码：`console/src/ai/perf-live.test.ts`、`console/src/ai/resultValidator.ts`、`console/src/ai/resultValidator.test.ts`
