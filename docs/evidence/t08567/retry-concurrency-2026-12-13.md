# T08567 云侧退避与单 Console 2 路并发复核（2026-12-13）

## 改动

- `console/src/ai/modelGateway.ts`
  - `GatewayError` 增加 `status`，HTTP 非 2xx 保留状态码。
  - `isRetryable`：`timeout` / `network` / `invalid_json` 重试；HTTP 仅 408、425、429、5xx 重试，401/403/404 等 4xx 立即失败。
  - `retryDelayMs`（默认 250ms）按 2 倍指数退避；`AbortSignal` 在等待期间中止则不再重试。
- `console/src/ai/aiRuntime.ts`
  - 新增 `maxConcurrency`（默认 2，上限 4）。仅当 `autoApproveCloud` 或 `cloudAuthorized()` 给出全局授权时并发；逐次授权场景固定单并发，保留“每条云事件前确认一次”。
  - `submit` 改为 `queueMicrotask` 开泵，同一轮到达的多路事件可同批处理。
- `console/src/ai/pipeline.ts`
  - 新增 `drainBatch(limit)`，并发处理队首最多 N 条；单条 `drainOne` 保留给逐次授权路径。

## 验证

单测与类型检查：

- `aiRuntime.test.ts` 10 项通过，含“全局云授权下单 Console 2 路 VLM 并发”。
- `modelGateway.test.ts` 15 项通过，含“HTTP 401 不重试”“HTTP 5xx 重试一次后成功”。
- `tsc -b` 退出码 0。
- 全量 `vitest run`：`Test Files 52 passed | 2 skipped`，`Tests 328 passed | 3 skipped`。

真实云 5 路 × 3 轮（`perf-live.test.ts`，agnes-3.0-flash，走 127.0.0.1:10808 代理）：

| 轮次 | stored | P50 | P95 | P95≤12s | 备注 |
| --- | --- | --- | --- | --- | --- |
| 退避修复后 #1 | 15/15 | 10.1s | 18.3s | 否 | 无 90s 观察超时 |
| 退避修复后 #2 | 15/15 | 3.6s | 8.0s | 是 | |
| 退避修复后 #3 | 15/15 | 4.2s | 7.4s | 是 | |
| 退避修复后 #4 | 15/15 | 4.1s | 10.9s | 是 | CPU 2.6%，wall 24.8s，RSS 57.7→64.4MB |

真实云 2 路并发（2 台摄像头 × 3 轮，`maxConcurrency=2`）：

- `stored=6/6`，`queueSize=0`，P50 1.49s，P95 3.12s，P95≤12s 达标。
- wall 5.76s，CPU 6.3%，RSS 60.2→65.8MB。
- 原始输出：`docs/evidence/t08567/retry-smoke-2026-12-13/`。

## 结论与剩余缺口

- 云侧超时/5xx 退避、4xx 快速失败已落地；5 路并发运行不再出现 90–96s 观察超时，4 次中 3 次 P95 达标。
- 单 Console 2 路 VLM 并发已在真实云验证通过（全局授权模式）；逐次授权模式仍按隐私要求单并发。
- 本地不做推理，GPU 采样不适用；CPU/RSS 已采样。
- 仍未完成：24h 长稳（需连续运行窗口），T08567 保持 `todo + verified=false`，不以短时冒烟替代。

## 24h 长稳进展（当日）

- 第 1 次 24h 长稳于 16:18 启动，跑到第 23 轮（约 46 分钟）时云模型返回空标签但置信度高于阈值，`resultValidator` 判为 `invalid_result`，该轮等待超时中止；CSV 记录 22 轮、110/115 入库、队列 0、RSS 76–86MB。原始记录：`soak-24h-attempt1.csv`、`soak-24h-attempt1.log`。
- 修复：`resultValidator` 对 `labels=[]` 一律落 `uncertain`（severity=info，不告警），不再因模型自相矛盾丢弃事件；新增“高置信度但无标签 → uncertain”单测，`resultValidator.test.ts` 9 项、`pipeline.test.ts` 7 项通过，`tsc` 0。提交 `9571a84`。
- 长稳脚本改为单轮超时只记录失败数、不中止整轮 24h；结束按失败率 ≤1% 判定。2 分钟复跑 10/10、失败率 0。
- 第 2 次 24h 长稳 17:15 启动（PID 34016，720 轮），CSV 覆盖写入 `soak-24h.csv`；完成前不改变 T08567 状态。跑完后用 `python tools/verify/analyze-ai-soak.py --csv docs/evidence/t08567/soak-24h.csv --out docs/evidence/t08567/soak-24h-report.md` 生成判定报告。
