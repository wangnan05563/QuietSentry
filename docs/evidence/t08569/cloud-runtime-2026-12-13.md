# T08569 真实云 VLM 运行期复核（2026-12-13）

## 结论

真实云模型已接入生产 AI 值守链路，AI-FR-04/05/06 的核心路径本轮有实测证据；但 T08569 要求的「全量 P0 + §12.3 150 条测试集」仍未完成，任务保持 `todo + verified=false`。

## 本轮实测

- 模型：Agnes `agnes-3.0-flash`，端点 `https://apihub.agnes-ai.com/v1`，经系统代理 `127.0.0.1:10808`。
- 链路：`AiRuntime` → `ModelGateway` → `VlmEngine` → `validateObservation` → `ObservationStore` → `AlertPolicy`。
- 规模：5 台摄像头 × 3 轮 = 15 条事件；证据帧为真机 720×1280 门口帧。
- 结果：15/15 全部入库，`queueSize=0`；P50 3.2–4.4s，P95 9.3–13.3s；一次运行出现 1 条 `urgent` 观察，其余为 `info`。
- 结构化观察字段（summary / labels / confidence / evidence_indices）通过 `ai_observation_v1` 校验后存储；低置信度空标签会落成 `uncertain`，不再整条失败。

详见 `docs/evidence/t08567/report-perf-cloud-2026-12-13.md`；原始输出在同目录 `perf-cloud-*.txt`。

## 覆盖的 AI-FR

| FR | 本轮证据 | 结论 |
| --- | --- | --- |
| AI-FR-04 门控 + VLM 复核 → 结构化 JSON / 证据帧 / Schema 校验 / 存储 | 15 条真实云观察全部入库；`validateObservation` 校验 | 核心路径通过 |
| AI-FR-05 低置信度与异常 | 新增低置信度空标签 → `uncertain` 单测；云帧实际触发 | 代码级通过，UI 展示未走查 |
| AI-FR-06 事件详情查看观察与证据 | T08607 真实片段播放已闭环；观察存储可按事件检索 | 既有证据通过 |

## 仍未完成

1. §12.3 的 150 条标注测试集（宝宝/作业/门口各 50 条）不存在，无法做全量模型准确率与误报率验收。
2. 全量 P0 的 UI 逐项走查（场景创建、告警分级、对话边界、模型切换、反馈）未在本轮逐项截图取证；现有 317 项单测 + 既有真机冒烟只覆盖部分。
3. 云侧 5 次运行 2 次超时，长稳与限流退避未验证。

## 判定

T08569 保持 `todo + verified=false`；本轮把阻塞从「无真实 VLM」更新为「缺 §12.3 测试集 + 全量 P0 UI 走查」。不把核心路径通过冒充全量验收。

## 代码与提交

- `console/src/ai/resultValidator.ts`：低置信度空标签 → `uncertain`。
- `console/src/ai/perf-live.test.ts`：真实云五路事件链路。
- 提交：`5d45952`（与 T08567 共用；本轮仅新增本证据文档）。
