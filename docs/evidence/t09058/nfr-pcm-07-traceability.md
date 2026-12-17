# NFR-PCM-07《图表重绘》需求追溯与覆盖核对记录（T09058）

- 核对日期：2026-12-17
- 项目：QuietSentry二期（`c0c7930f-dad2-4526-90d4-e11f826042df`）
- 核对范围：仅逐条核对 **NFR-PCM-07《图表重绘》** 是否已有计划/待办承接；只补关联或登记缺口，不扩展实现范围。
- 数据来源：MTask `mtask_list_matrix` / `mtask_list_plans`（完整模式）/ `mtask_list_tasks`（scope=all）只读查询。

## 1. 需求矩阵行

| 字段 | 值 |
| --- | --- |
| 需求 id | `5fb38001-1467-4539-9a3d-3aee91c89a3e` |
| 编号 | `NFR-PCM-07` |
| 标题 | 图表重绘 |
| 验收口径 | 图表重绘；单帧 ≤ 8 ms；Canvas 2D，60 s 窗口 30–1800 点 |
| PRD 定位 | `§11.1`（`16-PC端监控PRD.md`，prdId `3b408444-fea0-4acb-81fd-38516eb59d62`） |
| 优先级 | `p1` |
| 需求状态 | `doing`（派生：关联待办 T09058 尚未完成；T09055 已 done） |

## 2. 关联计划归属（`plan.req_ids`）

| 计划 id | 标题 | 状态 / 进度 | 是否命中 `5fb38001…` | 关联待办 |
| --- | --- | --- | --- | --- |
| `d48bfb56-d937-4a76-a3cf-dba587cca4ae` | 优化图表与列表性能 | done / 100% | 是（`reqIds` 含 NFR-PCM-06 `8140dd99…` 与 NFR-PCM-07 `5fb38001…`） | T09055 |
| `b5111b71-0bdc-411b-81f5-b3399afed5c4` | 需求追溯与覆盖核对 | todo / 0% | 是（`reqIds` = [`5fb38001…`]） | T09058 |

补充：`mtask_list_plans` 完整模式共 71 条计划，`withReqAnchors=40`、`withDeps=61`；按 `5fb38001…` 全量匹配仅上述 2 条，无遗漏或悬空引用。

## 3. 待办承接归属（`task.req_ids` / `fromPlanId`）

| 待办 | 标题 | 状态 | `req_ids` | `fromPlanId` | git 关联 |
| --- | --- | --- | --- | --- | --- |
| T09055 | [PRD] 优化图表与列表性能 | done（verified=false） | `["8140dd99…","5fb38001…"]` | `d48bfb56…` | `6a3944e`（1 条，source=agent） |
| T09058 | [PRD] 需求追溯与覆盖核对 | todo → 本单处理中 | `["5fb38001…"]` | `b5111b71…` | 本单落档后关联 |

## 4. 结论

- **NFR-PCM-07 已有明确计划归属与待办承接，无覆盖缺口**：主实施计划 `d48bfb56…`（done，已由 T09055 交付并在 `console/src/monitor/renderPerf.ts` 落地口径与测试，提交 `6a3944e`）覆盖实现与验证；核对计划 `b5111b71…` 由本单 T09058 承接。
- 需求矩阵行 `linkedPlans` 2 条、`linkedTasks` 2 条与计划/待办的 `req_ids`、`fromPlanId` 双向一致，未发现需要补挂接的关联，亦未产生新的缺口单。
- 说明：T09055 的实现验证为模块级（详见 T09055 处理结果），真实浏览器/WebView 中的 55 fps 滚动与 8 ms 单帧实测属实现接入后的验证缺口，已在 T09055 结果中登记，不在本追溯核对单内扩展实现。