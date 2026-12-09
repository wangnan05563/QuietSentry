# T08605 Console 云模型（Agnes）接入与生产包运行期验证

- 日期：2026-12-10
- 任务：T08605【缺环境】AI 值守真机抓包与外部渗透复验
- 设备：Samsung SM-G9980（`R5CR716VVEM`，Android 15）
- 云服务：`https://apihub.agnes-ai.com/v1`，模型 `agnes-3.0-flash`

## 结论

Console 生产包已完成云模型接入、GUI 密钥读取、逐次上传授权和真实云调用验证。

- 最终生产包 GUI 云测试成功：`1584ms`（同包前几次复验为 `1279ms`、`2266ms`）。
- 每次测试都重新弹出“允许本次上传 / 跳过本次”确认，没有复用上一次授权。
- 单帧来自真机 `SM-G9980`，上传前已按场景裁剪/模糊，不含音频。
- 回环网卡抓包捕获到 `CONNECT apihub.agnes-ai.com:443`，时间与授权点击一致。
- API Key 只保存在 Windows Credential Manager（`QuietSentry/ai/cloud-agnes`），未写入仓库、日志、报告或 MTask。

仍然缺 **第三方外部渗透**，因此 T08605 整体保持待办，不能标记为已验证。

## 本轮修复的根因

此前生产包云测试一直返回 `Failed to fetch`。通过 WebView2 CDP 给 `window.fetch` 加日志后定位到：

- GUI 的“云模型测试”把**全量模型列表**交给 `VlmEngine` 路由，默认策略是 `local_first`；
- 本地模型 `local-vlm` 排在前面，测试请求被路由到 `http://127.0.0.1:11434/v1/chat/completions`；
- 本机没有运行 Ollama，于是浏览器直接报 `Failed to fetch`，根本没有请求 Agnes。

修复：`cloudTest.ts` 只把**被测云模型**构造成测试网关，再交给 `VlmEngine`，强制测试走云端。新增 `cloudTest.test.ts` 锁定该行为：模型列表同时包含本地和云端时，请求必须只发往 `apihub.agnes-ai.com`。

## 生产包

- 安装包：`release/QuietSentry-Console-0.1.0-20261209.1-x64-setup.exe`
- 便携版：`release/QuietSentry-Console-0.1.0-20261209.1-portable.exe`
- 安装目录：`C:\pyfix_tmp\qs-e2e`
- 安装包 SHA-256：`F776872FC936386BDF38C737C3AF81F5413E7C78B39F64A730C643915AC52887`
- 安装包大小：3,562,566 bytes；便携版 14,314,496 bytes
- CSP 最终为 `connect-src ipc: http://ipc.localhost http://127.0.0.1:* http://localhost:* https:`，没有保留调试端口。

## 验证记录

### 单测与构建

- `npm test`：**313 passed / 1 skipped**（50 个测试文件通过，1 个跳过）。
- `npm run tauri build` 成功。
- 调试构建曾临时启用 `--remote-debugging-port=9222`，仅用于定位 `Failed to fetch`；最终生产包已移除该参数。

### 生产包 GUI 云测试

前两次使用同一份生产代码（`connect-src *`）：

- `03:31:08` 审计：`等待用户确认 / cloud-agnes · 1 帧 · SM-G9980`
- `03:31:13` 审计：`成功 / cloud-agnes · SM-G9980 · 2266ms`
- `03:42:19` 审计：`等待用户确认 / cloud-agnes · 1 帧 · SM-G9980`
- `03:42:22` 审计：`成功 / cloud-agnes · SM-G9980 · 1289ms`

最终 CSP 收紧为 `connect-src https:` 后重新安装并复验：

- `03:51:33` 审计：`等待用户确认 / cloud-agnes · 1 帧 · SM-G9980`
- `03:51:36` 审计：`成功 / cloud-agnes · SM-G9980 · 1279ms`
- `03:52:20` 审计：`等待用户确认 / cloud-agnes · 1 帧 · SM-G9980`
- `03:52:23` 审计：`成功 / cloud-agnes · SM-G9980 · 1007ms`
- `04:01:59` 审计：`等待用户确认 / cloud-agnes · 1 帧 · SM-G9980`
- `04:02:03` 审计：`成功 / cloud-agnes · SM-G9980 · 1584ms`
- 返回示例：`summary` 为“在黑暗环境中，一台电脑显示器亮着，显示着包含数据表格的蓝色界面……”；`labels` 含“monitor display / dark environment”，`confidence` 0.95。

### 运行期抓包

在 `\Device\NPF_Loopback` 上按 `tcp port 10808` 抓包，文件为本目录 `cloud-test-loopback-2026-12-10.pcapng`。抓包对应 `03:42:21` 的生产包云测试。

关键帧（`tshark-connect-targets.txt`）：

```text
988  2026-12-10T03:42:21.190115000+08:00  stream 27  apihub.agnes-ai.com:443
```

这条 `CONNECT` 与授权点击同一秒发生，说明生产包 WebView2 确实通过系统代理向 Agnes 发起了连接。TLS 内层载荷加密，云端返回内容由审计记录和 GUI 结果共同证明。

最终 CSP 包（`04:02:03`）重新安装后又成功调用一次（1584ms）；该次未再单独抓包，云调用成功由审计记录与 GUI 返回证明。

## 安全边界

- API Key 仅存在 Credential Manager，读取走 Tauri `ai_key_read`，渲染层不落盘。
- 抓包文件只含代理 `CONNECT` 目标，不含 API Key 或请求正文。
- 上传弹窗明确显示真实设备、帧数、人脸模糊、仅本次生效。
- 每次云事件处理完即复位授权，下一次上传必须重新确认。
- 最终 CSP 从通配 `*` 收紧为 `ipc:`、`http://ipc.localhost`、本地回环 HTTP 和个人云 HTTPS，不再无条件放行任意协议。

## 证据文件

- `docs/evidence/t08605/report-cloud-agnes-2026-12-10.md`（本报告）
- `docs/evidence/t08605/cloud-consent-2026-12-10.png`
- `docs/evidence/t08605/cloud-test-result-2026-12-10.png`
- `docs/evidence/t08605/cloud-test-loopback-2026-12-10.pcapng`
- `docs/evidence/t08605/tshark-connect-targets.txt`

## 未完成项

- 第三方外部渗透复验：未执行，需外部团队。
- T08566 的设备侧 30 分钟抓包、未授权探测与 SBOM/OSV 结果仍沿用原记录。
