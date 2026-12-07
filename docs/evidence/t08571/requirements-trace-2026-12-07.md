# T08571 需求追溯与覆盖核对（2026-12-07）

## 核对范围

- 项目：QuietSentry三期（`41a7858f-05b9-4fdc-8650-e83bec2298fc`）
- 数据源：MTask 需求矩阵 `GET /api/plans/prd-requirements?projectId=...`
- 本次任务指定需求：`EX-03《异常：设备离线》`
- 同时核对全部 20 条 PRD 需求是否存在无计划、无待办的孤儿条目。

## 矩阵结果

- 需求总数：20
- 有 `linkedPlans` 且有 `linkedTasks`：19 条
- 孤儿需求：1 条
  - `AI-FR-14`（P2）《只读 API / 插件》：`plans=0`、`tasks=0`，状态 `todo`

### EX-03 归属

- 需求：`EX-03`《异常：设备离线》，状态 `done`
- 关联计划：`需求追溯与覆盖核对`（id `e1d661cb-66cb-4ae1-a600-e7cb59bd9633`，status `done`）
- 关联待办：`T08571`《[PRD] 需求追溯与覆盖核对》（id `d96f3979-0ef3-4c73-8ddb-7a1435531f89`，status `done`，verified `false`）

结论：EX-03 已有明确计划归属与待办承接，满足本任务完成定义。T08571 自身仍为 `verified=false`，原因是本条是"核对"任务，需在核对结论回传后由流程确认，不是缺关联。

## 缺口登记

`AI-FR-14` 属于本任务说明中"不包含 P2/P3 范围"的条目，不在本次补关联范围；但它是矩阵中唯一无计划、无待办的孤儿条目。处理方式：

- 建派生待办登记缺口，建议标题：`【AI回写待审核】补 AI-FR-14 只读 API/插件计划（P2 范围外）`
- `derivedFrom: T08571`
- 项目：QuietSentry三期

## 证据

- `C:\PYFIX_~4\qs-req.json`：本次拉取的 20 条需求原始 JSON（临时文件，任务结束后清理）。
- 关键统计命令输出：

```text
total 20
zero 1
AI-FR-14 todo 只读 API / 插件 plans 0 tasks 0
EX-03 done 异常：设备离线 plans 1 tasks 1
```
