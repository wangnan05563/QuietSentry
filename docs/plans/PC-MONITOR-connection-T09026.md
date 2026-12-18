# PC 端连接监控实施记录（T09026）

对应 PRD：`docs/16-PC端监控PRD.md` §7.1 PCM-FR-01 ~ PCM-FR-10；任务 T09026。

## 已实现

- `console/src/crossStatus.ts`：主状态新增 `connecting`、`reconnecting`；补充链路抖动、重连、离线、心跳过期、工况（热保护/低电量/暂停/遮罩/限流/时间限制）、存储不足、恢复、授权拒绝、发现/配对/探测/心跳成功、低频、错过同步、手动重试、状态同步、流媒体等原因码。
- `console/src/pcMonitor.ts`：
  - 采样/日志契约：`ConnectionSample`、`ConnectionLog`、`ConnectionLogStore`（每设备 5000 条上限，按级别/设备/类别/关键字筛选）。
  - 判定：2000ms 周期、1500ms 超时；RTT >150ms 连续 3 次或码率低于近 30 点中位数 50% 持续 10 秒 → `jitter`；连续 miss ≥5 或中断 ≥15 秒 → `offline`；退避 `min(500×2^(n-1), 8000)`，满 10 次转 30 秒低频；heartbeatAge >60s WARN / >180s ERROR；`paused`/`masked` 保持工况不判离线；401 进入 `auth_expired` 不自动重试，证书指纹不一致进入 `insecure`。
  - 汇总：`summarizeFleet`（在线数、P50 延迟、探测成功率、24h 事件数、60 格可用率）、`planProbeQueue`（本地不占远端 4 并发名额、排队/超容量）、`summarizeMissedEvents` / `fetchMissedEvents`（重连后错过事件摘要与 `since` + `limit=500` 翻页）。
  - 通知与诊断：`LocalAlertNotifier`（60 秒冷却、异常类型去重）；`redactText` + `scanSensitive` + `buildDiagnosticBundle`（Markdown/JSON 脱敏诊断包，包含最近 180 样本、24h 小时降采样、最近 500 条日志，命中敏感字段中止导出）。
- `console/src/pages/ConnectionMonitorPage.tsx`：总览、连接监控、日志中心三视图；4 KPI、设备卡与 60 格可用率条、Canvas 实时链路（60/300/900 秒窗口、RTT/码率/心跳指标、150ms/400ms 色带）、最新日志、状态机条、重连退避面板、连接信息、迁移时间线、480px 详情抽屉、本地异常通知、错过事件摘要、脱敏诊断包导出、键盘快捷键。
- 接入：`App.tsx` 新增 `connections` 视图与导航入口、`ConnectionLogStore` 实例；`ui/actions.ts` 增加导航文案；`styles.css` 增加 `.pcm-*` 样式与 1279/1023 响应式及减弱动效。
- 测试：`console/src/pcMonitor.test.ts` 11 用例覆盖退避序列、重连/离线/低频状态迁移、15 秒离线、paused/masked、抖动 RTT 与码率中位数、恢复清零、401 与指纹不一致、心跳告警级别、工况优先级、KPI/队列/超容量、日志上限与筛选、通知冷却、错过事件摘要、诊断包脱敏。

## 验证

- `node .\node_modules\vitest\vitest.mjs run src/pcMonitor.test.ts --reporter=basic`：11 passed。
- 全量 console 单测：93 passed | 3 skipped，548 passed | 4 skipped。
- `node .\node_modules\typescript\bin\tsc -b`：exit 0。
- `npm run build`：tsc + vite build 成功（dist 产物生成）。

## 边界与未验证项

- 当前 PC 端监控周期采样由 App 现有 `devices` 快照驱动（每设备 ≥1800ms 采样一次），未在本次接入真实 HTTP `/api/status` 主动探测与真实 2000ms 定时请求；网络适配器可通过 `ConnectionProbeTracker.record` 接入真实探测结果。
- 设备心跳年龄 `heartbeatAgeMs` 目前无 `Device` 字段映射，页面默认未传（引擎与测试已支持）。
- 未做真机/浏览器手工 UI 走查与 PRD §12 TC-01~TC-20 全量验收；真机异常注入联调见 T09028。验证等级：Node 单元测试 + TypeScript 编译 + Vite 构建。