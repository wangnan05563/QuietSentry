# T08567 / T08605 真实云 VLM 与 AI 值守实测（2026-12-18）

## 结论

本轮在 Windows 实机用真实云模型（Agnes `agnes-3.0-flash`）重新跑了 AI 值守链路：单帧结构化复核、5 台摄像头 × 3 轮事件、单 Console 2 路并发均通过并入库；过程中定位并修复了两个真实问题：

1. **云端点不可达**：旧默认端点 `https://apihub.agnes-ai.com/v1` 在本机连接超时；`https://apihub.agnes-ai.cn/v1` 正常（`GET /models` 200），已统一改为 `.cn`。
2. **429 限流丢事件**：连续快速调用触发云侧 429 后，事件已被移出队列并标记失败、状态机降级且无自动恢复，导致「事件不丢 / urgent 不丢」不成立。已改为链路级失败事件放回队首 + 自动 tick 退避恢复后重试，并补单测锁定。

**T08567 仍不满足「24h 长稳 + 本地 CPU/GPU 资源阈值」的完成定义，保持待办；T08605 仍缺第三方外部渗透。**

## 环境

- 主机：`DESKTOP-N204S3J`，Windows，Node `v22.23.2`
- 模型：Agnes 云 VLM `agnes-3.0-flash`，端点 `https://apihub.agnes-ai.cn/v1`
- 证据帧：`docs/evidence/t08603/device-camera-frame-2026-12-08.jpg`（真机 720×1280 暗光门口帧）
- 真机：SM-G9980（serial `R5CR716VVEM`）经 `adb devices` 在线（本轮未驱动真机，用历史真机帧）

## 实测结果

### 1. AI 离线单测（无网络）

`vitest run src/ai`：26 文件通过 / 3 skip（live 用例在无密钥时 skip），**206 项通过 / 4 skip**；`tsc -b` 0 错误。

### 2. 真实云单帧复核（`cloud-live.test.ts`）

- 未授权时 0 次网络请求。
- 授权后 `https://apihub.agnes-ai.cn/v1/chat/completions` 1 次调用成功：`latencyMs=1458`，`costCny=0.001846`，返回结构化 JSON（`summary/labels/confidence/evidence_indices`），模型自述画面为室内天花板/仓库、强光模糊、无门口/无疑似陌生人，`labels=[]`、`confidence=0.9`。

### 3. 5 路事件与 2 路并发（`perf-live.test.ts`）

| 运行 | 场景 | 入库 | P50 | P95 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 修复前-1 | 5 路 × 3 轮 | 15/15 | 2307 ms | 8961 ms | 单轮通过；CPU 1.7%，RSS 60.2→64.7 MB |
| 修复前-1 | 2 路并发 × 3 轮 | 0/6 | — | — | 90s 等待超时 |
| 修复前-2 | 5 路 × 3 轮 | 14/15 | — | — | 第 15 条云端返回 429（`perf-3-5` 失败），状态机 `degraded`，autoTick=false 不恢复 → 等待超时 |
| 修复前-2 | 2 路并发 × 3 轮 | 6/6 | 5098 ms | 12015 ms | 通过；P95 略超 12s |
| **修复后** | **5 路 × 3 轮** | **15/15** | **2438 ms** | **8290 ms** | **通过**；wall 19.1s，CPU 1.6%，RSS 73.1→75.2 MB，全部 `stored` |
| **修复后** | **2 路并发 × 3 轮** | **6/6** | **1199 ms** | **5951 ms** | **通过**；wall 8.4s，CPU 0.6%，RSS 75.2→76.4 MB，全部 `stored` |

- 云侧对短时间突发请求会返回 429 且未带 `Retry-After`；单帧冒烟稳定在 1–8s 区间，波动明显。
- 所有入库观察为 `info`（画面为模糊强光帧，模型输出 `empty_labels` → `uncertain`，属预期）。

## 本轮修复（AI 功能）

1. **云端点默认值**（7 个文件，`.com` → `.cn`）：
   - `console/src/ai/ui/AiModelSettings.tsx`（默认值与输入占位符）
   - `console/src/ai/cloud-live.test.ts`、`perf-live.test.ts`、`perf-soak.test.ts`
   - `console/src/ai/aiRuntime.test.ts`、`cloudTest.test.ts`、`vlmEngine.test.ts`
2. **链路级失败不丢事件**：
   - `console/src/ai/pipeline.ts`：`PipelineOutcome` 失败时附带 `entry`；新增 `requeueFront()` 放回队首保持顺序。
   - `console/src/ai/aiRuntime.ts`：对 `HEALTH_FAIL_REASONS`（429/超时/断网等 `http/network/timeout`）失败的事件放回队首并写审计 `ai.observe.requeue`，随后由状态机降级与自动 tick 恢复后重试。
   - `console/src/ai/aiRuntime.test.ts`：新增单测「链路级失败不丢事件：429 事件放回队首，降级恢复后自动重试入库」。
   - `console/src/ai/perf-live.test.ts`：实测运行时启用 `autoTick: true`（与生产默认一致），模拟真实降级恢复链路。

## 证据命令

```powershell
cd D:\Code\QuietSentry\console
$env:AGNES_API_KEY='<key>'
node .\node_modules\vitest\vitest.mjs run src/ai --reporter=basic
node .\node_modules\vitest\vitest.mjs run src/ai/cloud-live.test.ts --reporter=verbose
node .\node_modules\vitest\vitest.mjs run src/ai/perf-live.test.ts --reporter=verbose
node .\node_modules\typescript\bin\tsc -b
```

## 未完成 / 下一步

1. 24h 长稳（`perf-soak.test.ts`，`SOAK_MINUTES=1440`）未跑；当前只有 20s 级样本。
2. 本地 VLM/GPU 场景的空闲 CPU ≤5%、峰值 ≤30% 资源阈值未测（本轮全走云模型）。
3. §12.3 的 150 条标注金标集仍缺失，T08551 无法产出 Precision/Recall。
4. 第三方外部渗透复验（T08605）仍需外部安全团队执行。
5. 云侧 429 限流目前靠退避 + 重排队兜底，若后续仍频繁触发，建议联系供应商确认 RPM/TPM 配额或增加请求节流（本轮已记录 15 次连续调用触发 429 的现象）。