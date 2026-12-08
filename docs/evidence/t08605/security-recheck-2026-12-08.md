# T08605 AI 值守抓包与外部复验（2026-12-08）

## 范围与环境

- 设备：Android 模拟器 `mb_t07202`（API 34、x86_64、`hw.camera.back=emulated`），APK `com.quietsentry.app` debug `0.1.0-20261203.2`。
- 设备服务：值守运行中，监听 8080/8443/8554；本机通过 `adb forward tcp:18443 tcp:8443` 只做 TLS 未授权探测。
- 主机：Windows，Console 源码 `main@c6793f8`；本次未启动 Console GUI，主机侧 30 分钟抓包被系统/构建下载流量污染，不作 Console 结论。
- 本轮初始未覆盖：真实云模型账号、最终 NSIS 安装包二进制 SBOM、第三方外部渗透。
- 补做：最终 NSIS 安装包已从 GitHub Release 下载并生成按产物哈希绑定的 SBOM，见 `final-nsis-sbom-2026-12-08.md`。

## 根因

T08566 的代码级审计已覆盖路由、密钥、删除、角色等 10 项，但缺三类运行期证据：设备侧 30 分钟抓包、真实云账号上传确认、打包产物依赖扫描与外部渗透。本任务只对可执行部分取证。

## 影响范围

- 设备侧“默认 0 帧出局域网”的默认姿态已有运行期证据。
- 依赖扫描发现 5 条 Rust 生产依赖告警与 15 条仅开发依赖告警；不影响本轮 P0 功能验收，但需后续升级。
- 云账号确认流程与第三方渗透仍未验证，T08566 不能据此转为 verified。

## 修复 / 取证（绝对路径与命令）

### 1. 设备侧 30 分钟抓包

- 命令：`adb -s emulator-5556 shell tcpdump -i eth0 -n -s 0 -w /sdcard/qs-t08605-device.pcap`
- 起止：2026-12-08 12:38:xx — 13:09:xx，`tshark -r ... -q -z io,stat,0`：1856.2 秒、1578 帧、145,567 字节。
- 过滤 `tcp.port==8080 || tcp.port==8443 || tcp.port==8554`：0 帧。
- 每 10 秒采样 `ss -tnp | grep com.quietsentry.app`，116 次全部无 ESTAB/SYN-SENT/CLOSE-WAIT；仅见三个 LISTEN：

```
LISTEN 0 64 *:8080 users:(("quietsentry.app",pid=5212,fd=63))
LISTEN 0 8  *:8554 users:(("quietsentry.app",pid=5212,fd=129))
LISTEN 0 64 *:8443 users:(("quietsentry.app",pid=5212,fd=94))
```

- 同抓包中的外部 443 目标 `172.217.112.4~119.4`、`69.171.235.22`、`103.252.115.169`、`114.250.69.37`，采样归属为 `id.gms.unstable(pid 5050)` 与 `s.youtube.music(pid 5896)`，不是 QuietSentry。
- 摘要文件：`docs/evidence/t08605/device-30min-summary.txt`。

### 2. 未授权接口探测

- `curl -k https://127.0.0.1:18443/api/status` → 401；`/api/events` → 401；`/api/snapshot`、`/api/pause` → 404 `not_found`（无令牌时不泄露端点存在性）。
- 仅本机 adb forward，未将 8443 暴露到局域网以外的网卡。

### 3. 依赖漏洞扫描

- 工具：`osv-scanner 2.7.1`。
- 输入：`console/package-lock.json`（247 包）、`console/src-tauri/Cargo.lock`（471 包）。
- 生产依赖 5 条：`chrono@0.4.45` 无人维护、`crypto-bigint@0.5.5` 时序变异、`libsqlite3-sys@0.30.1` RUSTSEC-2026-0459/CVE-2026-119375、`serde_json@1.0.154` RUSTSEC-2026-0649/0650。
- npm 生产依赖 0 条；仅开发依赖 15 条（vitest/vite/esbuild/tinypool/launch-editor），不随安装包发布。
- 摘要：`docs/evidence/t08605/osv-summary.txt`。
- 最终 Release 安装包补做：`setup.exe` SHA256 `ACF4...A6B7`，475 组件 CycloneDX SBOM，OSV 命中同上 5 条；详见 `final-nsis-sbom-2026-12-08.md`。

## 验证结论

| 项 | 结果 | 证据 |
|---|---|---|
| 默认配置设备侧 30 分钟无 AI 外联 | 通过（设备侧） | 1856.2 秒抓包 + 116 次套接字采样，App 0 外联、App 端口 0 帧 |
| Console 生产包默认 0 外联 | 未完成 | 本次未启动 Console，主机抓包污染，不能作为结论 |
| 云场景首次调用确认 | 核心路径通过；UI 未接线 | 真实 DeepSeek `deepseek-flash` + 真实设备帧，授权后 1 次请求、1.4s；未授权 0 请求；见 `deepseek-cloud-vlm-2026-12-08.md` |
| 日志/崩溃报告无密钥原图 | 代码级通过 | T08566 审计的 10 项与 67 用例 |
| 依赖扫描 | 已完成（最终 Release 安装包） | 源锁文件 + 最终 NSIS SBOM（475 组件、按 SHA256 绑定）；见 `final-nsis-sbom-2026-12-08.md` |
| 外部渗透 | 未完成 | 仅本机未授权探测；无第三方渗透 |

## 明确缺口（不伪造通过）

1. **真实云账号上传确认（UI 端到端）**：真实账号与生产网关路径已验证（`deepseek-flash`，授权后 1 次请求、未授权 0 请求）；但 Console UI 仍未接线 `apiKey` 读取与逐次 `cloudAuthorized`，无法在界面完成“确认后上传”。
2. **Console 生产包运行期抓包**：需启动最终安装包并在 AI 开启、拉流、对话期间抓 Windows WLAN/Loopback，当前主机抓包混入 npm/cargo/GitHub 下载流量，不能归因。
3. **第三方外部渗透**：未执行。

## 已补做

- **最终 NSIS 安装包 SBOM**：已下载 GitHub Release 官方资产，生成 475 组件 CycloneDX SBOM 并按 `setup.exe` SHA256 绑定；PE 内部符号级枚举不可行，边界见 `final-nsis-sbom-2026-12-08.md`。
- **真实云 VLM 核心路径**：`deepseek-flash` 接收真实设备帧，未授权 0 次网络请求、授权后 1 次请求；UI 密钥读取与逐次授权仍未接线，见 `deepseek-cloud-vlm-2026-12-08.md`。

## 本次回写

- 新增本证据与两份摘要；T08605 保持 `todo`（缺环境），不标 done/verified。
- 抓包/扫描摘要和命令已落库；最终安装包 SBOM 与真实云 VLM 核心路径已补做，后续只剩 Console UI 云端授权接线、Console 运行期抓包与第三方外部渗透。
