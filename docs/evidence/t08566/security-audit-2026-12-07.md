# T08566 安全与隐私审计记录（2026-12-07）

## 范围与环境

- 审计对象：`D:\code\otherProjects\QuietSentry\console\src\ai` 及 Console 相关调用点。
- 环境：Windows 11 / Node / Vitest 2.1.9；浏览器实测使用 Vite `http://127.0.0.1:5199` + Edge headless CDP。
- 未覆盖：Android 端（`com.quietsentry.app`）网络抓包、真实云模型账号、外部渗透测试、真机摄像头链路。

## 自动化证据

命令：

```powershell
cd D:\code\otherProjects\QuietSentry\console
npx vitest run src/ai/modelGateway.test.ts src/ai/sceneCompiler.test.ts src/ai/keyStore.test.ts src/ai/auditLog.test.ts src/ai/injectionGuard.test.ts src/ai/intentRouter.test.ts src/ai/conversation.test.ts src/ai/resultValidator.test.ts src/ai/observationStore.test.ts
```

结果：

```text
Test Files  9 passed (9)
Tests       67 passed (67)
```

类型检查：`node node_modules/typescript/lib/tsc.js -b` 退出码 0，无输出。

## 逐项核对

| # | 验收项 | 代码/测试证据 | 结论 |
|---|---|---|---|
| 1 | 默认 0 帧出局域网 | `routeModel` 仅在 `privacy: "cloud"` 且 `cloudAuthorized` 时选云模型；本地模型端点经 `isLocalEndpoint` 限制为本机/私网；`modelGateway.test.ts` 覆盖公网拒绝与 HTTPS 强制 | 代码级通过；未做真实网卡抓包 |
| 2 | 云调用需确认 | `routeModel` 云端分支强制 `cloudAuthorized`；`local_preferred` 无本地模型时才按授权回退；`modelGateway.test.ts` 覆盖 | 代码级通过；未接真实云账号 |
| 3 | 云端 HTTPS | `validateEndpoint` 拒绝非 HTTPS 云端点；`modelGateway.test.ts` 覆盖 `endpoint_blocked` | 通过 |
| 4 | 不传音频 | `ScenePrivacy.audio: false`；`sceneCompiler.test.ts` 拒绝 `audio: true` | 通过 |
| 5 | 密钥不落明文 | `keyStore.ts` 仅通过 Rust `SecretVault` 写入，浏览器端不回读；后端不可用时 `UnavailableVault` 显式失败；`keyStore.test.ts` 9 例 | 代码契约通过；DPAPI 物理落盘仍为缺口 |
| 6 | 日志/崩溃报告无密钥/原图 | `auditLog.ts` 的 `redact` 清除 `data:image`、`sk-`、`Bearer`、`api_key/token/secret`；`auditLog.test.ts` 5 例覆盖写入与 JSONL 导出 | 代码级通过；未采集真实崩溃转储 |
| 7 | 提示注入防护 | `injectionGuard.ts` 不可信包裹 + 输出守门；8 条样例在 `injectionGuard.test.ts` 全识别、正常请求不误伤 | 通过 |
| 8 | 越权工具 | `intentRouter.ts` 工具白名单固定 9 个只读/草稿工具，不含设备控制；写操作只产出待确认；`intentRouter.test.ts`、`conversation.test.ts` 覆盖 | 通过 |
| 9 | 身份/医疗/法律断言 | `resultValidator.ts` 拒绝身份、医疗、法律断言；`resultValidator.test.ts` 覆盖；对话侧 `conversation.test.ts` 拒绝高风险请求 | 通过 |
| 10 | 删除级联与角色权限 | `observationStore.test.ts` 覆盖删除事件级联删除观察；`authorization.ts` 覆盖 Owner/Member/Guest 与撤销 Owner 断连 | 删除级联通过；角色权限仅 Console 侧，设备端强制未闭环 |

## 明确缺口（不伪造通过）

1. **未做真实抓包**：没有在 Android 真机或 Windows 网卡上抓取 AI 进程的出站流量，无法证明"运行期 0 帧出局域网"；当前只有路由代码与单测证据。
2. **角色权限未端到端闭环**：`App.tsx` 设置页明确提示"设备端仍需补齐'仅 Owner 可暂停'的服务端校验；未完成前 P0 不可验收"（约 2077 行）。Android 端鉴权不在本仓库，无法在本环境验证。
3. **DPAPI 物理落盘未接入**：`SecretVault` 目前是接口契约，`console/src-tauri` 尚无 AI 密钥专用命令；未接入前会显式失败，不会退回 localStorage。
4. **未做外部渗透**：未对 Console 打包产物做依赖漏洞扫描、模糊测试或第三方渗透。

## 结论

本仓库 Console 侧的 10 项安全检查均有代码与自动化用例支撑，67 个安全相关用例全绿，未发现代码级高危漏洞。但"所有 §12.4 安全验收项通过"需要真机抓包、Android 端角色校验与外部渗透共同证明，本环境无法完成，故任务保持 `done + verified=false`，并登记后续验证任务。
