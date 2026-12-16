# QuietSentry 三期 · PC 端监控产品需求文档

> 版本：v1.0（评审稿）
> 日期：2026-12-17
> 任务号：T09025
> 关联基线：[`PRD-QuietSentry.md`](PRD-QuietSentry.md)（Android 摄像头端）、[`PRD-QuietSentry-PC.md`](PRD-QuietSentry-PC.md)（一期 PC Console）、[`14-AI增强PRD.md`](14-AI增强PRD.md)（二期 AI 值守）
> 配套 Demo：[`PRD-QuietSentry-PC-MONITOR-DEMO.html`](PRD-QuietSentry-PC-MONITOR-DEMO.html)（单文件离线可打开）

## 0 一页结论

**一句话：** 三期把 PC Console 从「能看画面」升级为「能感知连接健康」的监控中枢——以设备心跳为主线，把连接状态、链路指标、异常日志和恢复路径集中到一屏，让断线**可解释、可恢复、可追溯**。

三个必须同时成立的产品判断：

1. **连接状态是一等公民，不是隐藏在「诊断」里的附录。** 用户的第一个问题永远是「现在能不能看到」，所以总览页首屏先回答「几台在线、哪台异常、为什么、下一步做什么」，实时画面与事件退居其次。
2. **坚持本地直连，不新增云中继与账号。** 三期完全复用 Android 现有局域网能力（mDNS `_quietsentry._tcp`、HTTPS 8443–8462、配对令牌与证书指纹、`/api/status` 心跳字段），PC 端不引入任何新的服务端组件；跨网访问只做「自带 VPN 通道（WireGuard/Tailscale）」的引导，不内置中继服务器。
3. **状态优先于数字。** 每个指标都必须有阈值、有语义色、有一句「我该怎么办」；任何异常不允许以沉默或一个孤立的「离线」二字收场。

P0 范围：连接总览仪表盘、设备连接状态卡片与指示器、延迟/码率实时曲线、连接状态机与重连可视化、实时日志中心、设备详情抽屉、本地异常通知、重连后「错过事件」摘要、脱敏诊断包导出。

P0 不做：云端中继、账号登录、跨网段自动穿透、长期（>24 小时）历史趋势存储、AI 预测性维护、对 Android 采集主流程的任何改动。

---

## 1 背景与目标

### 1.1 现状（以仓库实现为准）

QuietSentry 当前已具备一条完整的本地监控闭环，三期只做 PC 端的「连接监控层」，以下事实全部来自仓库代码与既有文档：

| 端 | 已落地能力 | 依据文件 |
| --- | --- | --- |
| Android 设备端 | HTTP 服务端口 8080–8099、HTTPS 服务端口 8443–8462；除 `/api/info`、`/api/pair` 外一律要求配对令牌（请求头 `X-Auth-Token`，播放器可用 `?token=`）；mDNS 注册 `_quietsentry._tcp`；`MAX_VIEWERS=5`、`MAX_CLIP_DOWNLOADS=2`、`MAX_CLIENTS=32` | `app/.../DeviceServer.kt`、`LanDiscovery.kt` |
| Android 状态面 | `GET /api/status` 已返回 22 个字段：`mode/battery/charging/thermal/storageFreeMb/version/watching/maxViewers/grants/live/frameCached/lastEventAt/heartbeatAt/throttled/stoppedReason/paused/masked/bitrateKbps/integration/serverTime`；`heartbeatAt` 每 30 秒由 `CaptureService` 刷新；`stoppedReason` 枚举 `NONE/LOW_BATTERY/LOW_BATTERY_STOP/HEAT/HEAT_STOP/TIME_LIMIT` | `DeviceServer.kt`、`GuardState.kt`、`PowerGuard.kt` |
| 事件面 | `GET /api/events` 支持 `limit/since/before` 与游标 `nextCursor`；`/api/thumbnail`、`/api/clip?part=main|prev`、`/api/snapshot`、`/api/live`（MJPEG，帧头带 `X-Timestamp`、`X-Person-Boxes`） | `DeviceServer.kt` |
| Windows Console | Tauri 2 + React + TypeScript + Rust core + WebView2；Rust 侧已有 `discovery/transport/reconnect/pairing/real_device/pause/security` 等模块；前端已有统一状态 `crossStatus.ts`（`unknown/discovering/unpaired/online/offline/paused/masked/auth_expired/insecure/error`）与错误码目录 `E_*`；状态轮询 3000 ms；断连退避 `500ms × 2^min(attempt,4)`（0.5/1/2/4/8 s 封顶），`auth_expired` 与 `tls` 类错误停止自动重连 | `console/src/crossStatus.ts`、`reconnectStore.ts`、`realDeviceStore.ts`、`App.tsx` |

**当前缺口（用户原话归纳）：**

- 状态散落在设备管理、监控页、设置页，没有一个「一眼看完所有设备连接健康」的总览。
- 设备从在线变离线时，用户只能看到「离线」两个字：无法区分是 Wi-Fi 抖动、设备被 Owner 暂停、隐私遮罩、热保护停止、低电量停止、令牌过期还是被第三方集成拉走带宽。
- 只有「当前值」，没有时间维度：没有延迟、码率、心跳年龄的曲线，也没有「最近 60 次探测」这种可回溯的可用率记录。
- 没有连接日志，也没有一键导出诊断包；排查问题靠口口相传。

### 1.2 目标与衡量

| 编号 | 目标 | 现状基线 | 三期目标值 | 测量方法 |
| --- | --- | --- | --- | --- |
| G-01 | 断线可解释率：离线/异常状态带有明确原因码、语义色与恢复建议 | 仅统一状态标签，无原因细分 | ≥ 95% 的状态迁移命中原因码表 | 100 次故障注入，人工核对界面文案 |
| G-02 | 状态变化可见时延（设备侧发生变化 → 总览界面可见） | 轮询周期 3000 ms，最坏约 3 s | P95 ≤ 2.0 s | 性能计时埋点，30 次样本 |
| G-03 | 总览首屏可交互（冷启动） | Console 冷启动 P95 ≤ 2.0 s | P95 ≤ 2.0 s（不退化） | 对照 PC 基线 NFR-01 同口径 |
| G-04 | 异常定位耗时（发现异常 → 确认原因） | 需要跨页翻找，无日志证据 | ≤ 30 s，总览 → 详情 1 次点击 | 5 名用户可用性走查 |
| G-05 | 无效重连次数 | 无抖动分级，短抖动即触发重连 | 短时抖动（<4 s）重连次数下降 ≥ 50% | 断连注入测试对比 |
| G-06 | 24 小时运行资源 | 既有长稳基线通过 | 4 设备轮询下进程内存增长 ≤ 50 MB，0 崩溃 | 24 h 隔离环境长稳 |

### 1.3 非目标

- 不做产品账号、登录、云同步、云中继、订阅付费。
- 不做远程控制手机（键鼠注入、ADB 调试），不依赖 USB 调试授权。
- 不做 Console 退出或 Windows 睡眠后的云端推送。
- 不新增 Android 端 HTTP 接口（P1 才评估状态推送通道，且必须向后兼容已发布 APK）。
- 不替代二期 AI 值守（`14-AI增强PRD.md`）与一期 PC Console 的实时观看、事件时间线能力；三期是在其之上增加连接可观测性。
- 不在 PC 端编辑 Android 端隐私遮罩区域、不做设备端采集参数远程调参。

### 1.4 术语

| 术语 | 定义 |
| --- | --- |
| 链路探测 | Console 定时向设备发起 `GET /api/status` 并记录成功与否、往返时延 RTT 的行为 |
| 采集心跳（heartbeatAt） | Android `CaptureService` 每 30 秒写入的「值守进程还活着」时间戳；与链路是否可达相互独立 |
| 心跳年龄（heartbeatAgeMs） | `status.serverTime - status.heartbeatAt`，两端同源设备时钟，不受 PC 本机时钟偏差影响 |
| 抖动（jitter） | 链路可达但质量下降：RTT 连续超阈值，或码率相对近 60 s 中位数腰斩 |
| 重连退避 | 失败后按指数递增的等待间隔：500 ms 起，×2，封顶 8 s（沿用 `reconnectStore.nextBackoff`） |
| 错过事件摘要 | 重连成功后以 `since=<lastSeenEventAt>` 增量拉取期间新增事件形成的摘要卡片 |
| 原因码 | 形如 `E_*` 或状态细分码的稳定标识，用于日志、通知、诊断包与界面文案对齐 |

---

## 2 竞品与技术调研

> 调研日期：2026-12-17。数据来源：GitHub REST API（仓库元数据：stars、license、语言、最近推送时间）与各项目 README / 官方文档；未做独立性能复现。Stars 为当日数值，仅作路线成熟度参考，会持续变化。

### 2.1 样本与选取标准

选取标准：在 GitHub 公开、可读取 README 或源码，且至少覆盖以下一条路线——(a) PC 端远程监控/投屏 Android；(b) 跨设备连接与互联协议；(c) 远程设备管理/设备农场；(d) 自托管遥测或探活监控；(e) 远程访问通道。

| 项目 | 路线 | Stars（2026-12-17） | 许可证 | 主栈 | 最适合借鉴 |
| --- | --- | ---: | --- | --- | --- |
| [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy) | PC 投屏/控制 Android | 158,292 | Apache-2.0 | C / SDL / FFmpeg | 局域网低延迟直连、零账号零联网、启动速度 |
| [barry-ran/QtScrcpy](https://github.com/barry-ran/QtScrcpy) | PC 多设备投屏 GUI | 33,317 | Apache-2.0 | C++ / Qt | 多设备列表与分组管理 |
| [KDE/kdeconnect-android](https://github.com/KDE/kdeconnect-android) 与 [KDE/kdeconnect-kde](https://github.com/KDE/kdeconnect-kde) | 跨设备互联协议 | 1,558 / 4,267 | GPL-2.0（Android 端） | Kotlin / C++ / Qt | UDP 广播发现 + TLS + 配对信任模型 + 插件化 |
| [DeviceFarmer/stf](https://github.com/DeviceFarmer/stf) | 浏览器远程设备农场 | 4,730 | Apache-2.0 | TypeScript / Node.js / ZeroMQ | 设备状态字典（connected/offline/unauthorized…）与设备健康看板 |
| [rustdesk/rustdesk](https://github.com/rustdesk/rustdesk)（含 [rustdesk-server](https://github.com/rustdesk/rustdesk-server)） | 自托管远程桌面 | 135,779（server 10,988） | AGPL-3.0 | Rust | 自托管信令/中继的取舍与代价 |
| [henrygd/beszel](https://github.com/henrygd/beszel) | 轻量 hub + agent 监控 | 28,175 | MIT | Go / PocketBase | 两组件部署、界面显性展示连接通道、添加入口一键生成配置 |
| [louislam/uptime-kuma](https://github.com/louislam/uptime-kuma) | 自托管探活/告警 | 95,630 | MIT | JavaScript / Vue / SQLite | Up/Down/Pending 状态页、90 天可用率条、通知去抖 |
| [netdata/netdata](https://github.com/netdata/netdata) | 实时遥测 | 81,930 | GPL-3.0 | Go / C | 秒级刷新、阈值色带、异常一眼可见 |
| [nicolargo/glances](https://github.com/nicolargo/glances) | 跨平台系统监控面板 | 34,119 | 见仓库 LICENSE | Python | 单进程极轻部署、REST/Web 双入口 |

### 2.2 逐项目架构拆解

#### 2.2.1 scrcpy / QtScrcpy：PC 直连环手机

- **架构与协议**：PC 通过 ADB 将 `scrcpy-server` 推送到设备并启动，借助 ADB 隧道/端口转发传输数据；设备端编码 H.264（默认）/H.265/AV1/VP8/VP9，PC 侧用 FFmpeg 解码、SDL 渲染；支持 `--tcpip` 走 TCP/IP（ADB 默认端口 5555）。不要求 root，不在设备上常驻应用。
- **数据流向**：设备采集 → 设备编码 → ADB 隧道 → PC 解码显示；键鼠事件原路反向注入。
- **服务端逻辑**：无独立服务端，ADB 充当控制平面。
- **亮点**：README 宣称 35–70 ms 低延迟、约 1 秒出首帧、30–120 fps；零账号、零联网、零广告；QtScrcpy 提供多设备列表、分组与按键映射。
- **痛点**：强依赖「开启 USB 调试」授权；定位是「控制手机」而非「长期值守监控」；没有心跳、离线判定、可用率曲线或告警；普通家庭用户开启 5555 端口的门槛高且存在暴露面。
- **对 QuietSentry 的启示**：QuietSentry 已有安装在设备上的 APK 服务，天然比 ADB 方案更适合家庭场景；QtScrcpy 的多设备卡片布局可以借鉴，但连接健康必须自建。

#### 2.2.2 KDE Connect：跨设备互联的信任模型

- **架构与协议**：启动后在 UDP 1716 广播 `kdeconnect.identity`（明文 JSON）；TCP 监听 1716，并可在 1714–1764 范围内取空闲端口（实际端口写在 UDP 广播里）；TCP 建连后双方以自签证书建立 TLS；配对通过 `kdeconnect.pair` 消息确认信任；能力以插件形式解耦（通知、剪贴板、文件、遥控、媒体控制等）。
- **数据流向**：设备对等互联，既有 TCP 短消息（JSON 包），也有按需建立的数据通道（文件走 SFTP 等）。
- **服务端逻辑**：无中心服务器，每台设备既是客户端也是服务端。
- **亮点**：即插即用发现、设备身份即凭证、插件可独立开关；跨桌面生态被大量用户评价为「装上后几乎不用管」。
- **痛点**：需要防火墙放行 1714–1764（UDP+TCP）；UDP 广播在 AP 隔离、跨网段、部分企业 Wi-Fi 下不可用；历史版本因「对未知对端忽略证书校验错误」出现过安全公告 CVE-2020-26164。
- **对 QuietSentry 的启示**：(1) mDNS/UDP 发现必须始终配手动 IP+端口兜底；(2) 证书指纹必须在首次配对时核对（对应现有 `E_FINGERPRINT_MISMATCH` 停止重连策略）；(3) 插件化思想可映射为 PC 端监控模块（心跳、事件、AI、通知各自独立）。

#### 2.2.3 DeviceFarmer STF：设备状态字典与设备农场

- **架构与协议**：Node.js 微服务集群。Provider 层通过 ADB 监控 USB 设备连接/断开，并为每台设备拉起 `stf-device` 进程；设备端部署 `minicap`（截屏流）、`minitouch`（触控注入）、`STFService`（Protobuf socket API）；服务间用 ZeroMQ + Protocol Buffers 通信；数据库为 RethinkDB；浏览器前端通过 WebSocket 与服务通信；屏幕刷新可达 30–40 fps。
- **数据流向**：设备 → Provider → 消息代理（triproxy）→ App/BFF → WebSocket → 浏览器；反向指令沿原路返回。
- **服务端逻辑**：典型的「应用层微服务 + Provider 设备层」两层结构，支持设备预约占用、占用者可见、设备清单检索。
- **亮点**：设备状态一眼可见（connected / offline / unauthorized / unplugged），并明确「谁在用」；支持远程 shell、日志流、电量健康、批量设备管理。
- **痛点**：部署极重（Node.js、RethinkDB、CMake 与多项原生依赖、Docker Compose 多服务）；依赖 ADB 与物理 USB 宿主机；为 QA 团队设计，个人或家庭无法维护。
- **对 QuietSentry 的启示**：「设备为什么不可用」必须成为独立字段并展示原因（QuietSentry 的 UnifiedState + `E_*` 已接近，本期继续细化工况）；微服务架构明确不采用，单机 Tauri 应用内聚即可。

#### 2.2.4 RustDesk：自托管的代价

- **架构与协议**：Rust 客户端 + 自托管服务端两件套：`hbbs`（信令/rendezvous，协助双方发现与打洞）与 `hbbr`（中继，打洞失败时转发）；默认也可使用公共服务器；端到端加密；覆盖 Windows/macOS/Linux/Android 等。
- **数据流向**：客户端注册到信令服务器 → 对端通过 ID 查找 → 直连或中继 → 媒体与输入通道。
- **服务端逻辑**：需要长期在线、公网可达、带域名与证书的服务器；中继消耗带宽。
- **亮点**：跨 NAT 能力完整，自托管避免被第三方平台绑定。
- **痛点**：中继/信令服务器是长期运维负担；AGPL-3.0 对二次集成与商业分发有约束；权限模型复杂。
- **对 QuietSentry 的启示**：三期不内置任何服务器；跨网络能力放到 P1，以「指导用户使用 WireGuard/Tailscale 等自有通道」的产品形态呈现，与 PC 基线 PC-FR-18 保持一致。

#### 2.2.5 Beszel：两组件监控的界面取舍

- **架构与协议**：Go 编写的两个二进制。Hub 基于 PocketBase（内置 SQLite），负责界面、历史与告警；Agent 部署在被监控主机上。认证以 SSH ed25519 密钥对为核心：Hub 默认主动通过 SSH 拉取（端口 45876），新版本支持 Agent 携带 Hub URL + token 主动 WebSocket 连 Hub，UI 上直接显示当前连接方式是 WebSocket 还是 SSH。
- **数据流向**：Agent 采集系统指标（CPU、内存、磁盘 IO、网络、温度、GPU、Docker 统计等）→ Hub 落库 → 图表展示；告警在 Hub 判定。
- **服务端逻辑**：单 Hub + 多 Agent，无外部数据库依赖；添加系统时由 Hub 生成一键安装命令。
- **亮点**：部署轻（两个容器）；「当前连接通道/模式」在界面显性展示；历史图表开箱即用；系统卡片直接给出最关键的几项资源消耗。
- **痛点**：面向服务器与容器，不覆盖手机摄像头、没有 MJPEG/事件语义；仍需自建 Hub。
- **对 QuietSentry 的启示**：连接模式（HTTPS + 证书 pin / 手动地址 / mDNS 发现）应显示在设备详情里；卡片放「最重要的 3–4 个指标」而不是全部字段；新设备接入给出可复制的步骤。

#### 2.2.6 Uptime Kuma：状态页与告警去抖

- **架构与协议**：Node.js + SQLite + Vue 的单体自托管应用；内置 HTTP(s)、TCP、Ping、DNS、Docker 容器等监控类型；定时主动探活，失败按重试策略确认后触发通知；支持大量通知渠道与公开状态页。
- **数据流向**：调度器探活 → 状态落库 → 状态页/仪表盘展示 → 通知渠道分发。
- **服务端逻辑**：集中式探活器，被测端无需安装任何程序。
- **亮点**：Up/Down/Pending 三态清晰；每个监控项带「最近 90 天可用率」小方块条，异常一眼定位到日；重试与通知去抖降低了误报。
- **痛点**：只回答「通不通」，没有链路质量曲线（延迟/码率/心跳年龄）；告警依赖外网通知渠道；不认识设备端业务字段。
- **对 QuietSentry 的启示**：(1) 「最近 60 次探测」小方块条纳入设备卡（PCM-FR-02）；(2) 失败分级（Pending → Down）与本期抖动/重连/离线三级判定同构；(3) 本期通知只走 Windows 本地通知 + 托盘，符合「无云」边界。

#### 2.2.7 Netdata / Glances：实时遥测的可读性

- **架构与协议**：Netdata 由每台主机上的 Agent 采集高密度指标，本地 Web 实时渲染，可选 streaming 汇聚到 parent；Glances 为单个 Python 进程，内置 Web UI 与 REST/XML-RPC 等 API。
- **亮点**：秒级刷新；图表带阈值色带；Glances 单进程极轻。
- **痛点**：指标密度过高，普通用户看完不知道该做什么；偏主机资源，缺移动设备与业务语义。
- **对 QuietSentry 的启示**：默认视图信息要克制——最多 4 张 KPI 卡 + 1 张主图；每张图带阈值色带与当前值；每个异常配一句行动建议。

#### 2.2.8 商业产品：AirDroid / Vysor 一类跨端工具

- **事实边界**：AirDroid、Vysor 等提供 Android 屏幕镜像、远程相机、文件互传等跨端能力，普遍以「账号 + 云端通道」为默认路径，免费档存在功能或时长限制。其价格、额度与套餐随地区和时间变化，本文按 `PRD-QuietSentry-PC.md` §2.1 的原则不引用具体商业条款。
- **亮点**：零配置、扫码即连、连接状态与引导完整。
- **痛点（相对 QuietSentry 路线）**：默认经过第三方云，与「无账号、无云中继、本地优先」的核心承诺冲突；家庭隐私场景说服力弱。
- **结论**：只借鉴其引导式接入与状态显性化，不采纳其账号/云通道模型。

### 2.3 竞品对比矩阵

| 维度 | scrcpy | KDE Connect | STF | RustDesk | Beszel | Uptime Kuma | QuietSentry 三期 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 连接方式 | USB / ADB TCP | 局域网 UDP 广播 + TLS | ADB（USB 宿主机） | 信令 + 打洞/中继 | Hub↔Agent SSH 或 WebSocket | 中心探活 HTTP/TCP/Ping | 局域网 mDNS + HTTPS 直连 |
| 需要账号 | 否 | 否 | 自建账号体系 | 自托管可无 | 自建管理员 | 自建管理员 | 否 |
| 云端/中心依赖 | 无 | 无 | 自建多服务 | 需自建服务器 | 需自建 Hub | 需自建服务 | 无 |
| 需要设备端安装 | 否（ADB 推送） | 是（App） | 是（多个组件） | 是（App） | 是（Agent） | 否 | 是（已有 QuietSentry APK） |
| 连接状态可视化 | 弱 | 中 | 强 | 中 | 强 | 强 | 强（本期核心） |
| 链路质量曲线 | 无 | 无 | 无 | 无 | 强（系统资源） | 仅可用率条 | 强（延迟/码率/心跳年龄） |
| 告警 | 无 | 无 | 无 | 无 | 有 | 强（需外网渠道） | 本地通知 + 托盘 |
| 设备工况语义（电量/温度/暂停） | 无 | 电量 | 有 | 无 | 温度/电池 | 无 | 完整（复用 `/api/status`） |
| 部署重量 | 极轻 | 轻 | 极重 | 中 | 轻 | 中 | 极轻（随现有 Console） |
| 许可证 | Apache-2.0 | GPL-2.0 | Apache-2.0 | AGPL-3.0 | MIT | MIT | 自有仓库 |

### 2.4 调研结论：采用与不采用

| 结论 | 来源依据 | 落到本 PRD |
| --- | --- | --- |
| 局域网发现必须有手动地址兜底，证书指纹首次配对必须核对 | KDE Connect、PC 基线 | PCM-FR-06、6.3、TC-02/TC-03 |
| 设备「为什么不可用」必须是独立原因，不能只给「离线」 | STF 设备状态字典 | 5.4 状态字典、PCM-FR-02/04 |
| 界面显性展示当前连接通道与安全模式（HTTPS + 证书 pin / 仅 HTTP 不安全） | Beszel 连接类型展示 | PCM-FR-06、UI 规范 10.3 |
| 每个设备卡放「最近 60 次探测」可用率条与阈值色带 | Uptime Kuma、Netdata | PCM-FR-02、PCM-FR-03 |
| 默认视图保持克制：≤4 张 KPI 卡 + 1 张主图 + 1 个列表 | Netdata / Glances 反面教训 | 10.1 布局、10.3 组件 |
| 不依赖 ADB、不内置信令/中继服务器、不做账号云通道、不引入微服务集群 | scrcpy / STF / RustDesk / 商业产品 | 1.3 非目标、4.1 架构 |
| 告警只走本地（Windows 通知 + 托盘），并提供冷却去重 | Uptime Kuma 去抖 + PC 基线通知边界 | PCM-FR-07、7.2 |

---

## 3 用户角色与用例

### 3.1 角色与权限

| 操作 | Owner | Member | Guest |
| --- | --- | --- | --- |
| 查看监控总览（在线数、状态、延迟） | 是 | 是 | 是（仅在线/离线二态） |
| 查看设备详情与链路曲线 | 是 | 是 | 否 |
| 查看连接日志、导出诊断包 | 是 | 是 | 否 |
| 触发「立即重试探测」 | 是 | 是 | 否 |
| 暂停/恢复采集 | 是（暂停）；恢复必须在设备端本机确认 | 否 | 否 |
| 管理通知开关与免打扰 | 是 | 是 | 否 |

### 3.2 核心用例

| 编号 | 用例 | 角色 | 前置条件 | 主流程 | 异常 / 分支 | 对应需求 |
| --- | --- | --- | --- | --- | --- | --- |
| UC-01 | 日常巡检 | Owner/Member | Console 已启动，至少 1 台已配对设备 | 打开总览 → 2 秒内看清「在线 x/y、平均延迟、异常设备」→ 点异常卡片进详情 | 无设备时展示空态与「添加设备」入口 | PCM-FR-01/02/06 |
| UC-02 | 抖动感知 | Owner/Member | 设备在线 | 连续 3 次 RTT > 150 ms 或码率腰斩 → 卡片出现「波动」角标与 WARN 日志，主状态保持在线 | 抖动持续超过 8 s 且探测连续失败 2 次 → 升级为重连中 | PCM-FR-02/03/05 |
| UC-03 | 断线重连 | Owner/Member | 设备在线或波动 | 探测连续失败 2 次 → 状态「重连中」，显示第 n 次与倒计时 → 退避重试 → 成功回在线并记录累计离线时长 | 连续失败 ≥5 次或离线 ≥15 s → 判离线并本地通知；10 次失败后转入 30 s 低频探测 | PCM-FR-04/07、6.1 |
| UC-04 | 识别设备特殊工况 | Owner/Member | 设备链路可达 | 读取 `paused/masked/throttled/stoppedReason/heartbeatAt` → 卡片与详情显示对应工况与行动建议 | `heartbeatAt` 落后 >60 s 判「采集疑似中断」 | PCM-FR-02/06、5.3/5.4 |
| UC-05 | 查看设备详情 | Owner/Member | 已配对设备 | 点击卡片 → 打开右侧抽屉 → 查看连接信息、状态字段全量、最近迁移时间线 | 设备离线时仍可看最后已知信息并标「数据截至 xx:xx:xx」 | PCM-FR-06 |
| UC-06 | 日志检索 | Owner/Member | 已有日志 | 进入日志中心 → 按级别/设备/类别筛选或输入关键词 → 点击单条看详情 → 复制 | 无匹配时展示空态并保留筛选条件 | PCM-FR-05 |
| UC-07 | 重连后补偿 | Owner/Member | 设备刚从离线恢复 | 重连成功 → 以 `since=lastSeenEventAt` 拉取 → 显示「错过 N 条事件」摘要 → 可跳转事件中心 | 设备端返回 401 → 转「授权过期」，不展示摘要 | PCM-FR-08、6.2 |
| UC-08 | 导出诊断包 | Owner/Member | 至少 1 台设备 | 设置/日志页点「导出诊断包」→ 选择范围 → 生成脱敏 Markdown/JSON | 导出内容再次做敏感词扫描，命中直接中止并提示 | PCM-FR-09、6.3 |

### 3.3 核心旅程：一次断线从发生到恢复

```mermaid
sequenceDiagram
    autonumber
    participant D as Android DeviceServer
    participant R as Console Rust Core
    participant U as Console React UI
    U->>R: 每 2s 请求设备状态
    R->>D: GET /api/status (HTTPS + 证书 pin + X-Auth-Token)
    D-->>R: 200 {rtt, bitrate, heartbeatAt, ...}
    Note over D,R: 第 1 次超时（1500ms）
    R-->>U: miss=1，状态保持 online，quality=jitter，写 WARN 日志
    Note over D,R: 第 2 次仍超时
    R-->>U: state=reconnecting，attempt=1，下次重试 0.5s 后
    R->>D: 退避重试（0.5s→1s→2s→4s→8s 封顶）
    Note over R,U: 离线持续 ≥15s 或 miss≥5
    R-->>U: state=offline，ERROR 日志 + Windows 本地通知
    D-->>R: 恢复响应 200
    R-->>U: state=online，写恢复日志（离线 xx 秒）
    R->>D: GET /api/events?since=lastSeenEventAt
    D-->>R: {events:[...], nextCursor}
    R-->>U: 显示「错过 N 条事件」摘要卡
```

---

## 4 系统架构

### 4.1 总体架构（无服务端组件）

```mermaid
flowchart LR
    subgraph Android["Android 摄像头端（已有，不改）"]
        CS[CaptureService<br/>采集/录制/检测] --> GR[GuardRuntime<br/>heartbeatAt 每 30s / throttled / stoppedReason]
        GR --> DS[DeviceServer<br/>HTTP 8080-8099 / HTTPS 8443-8462]
        CS --> DS
        ES[EventStore<br/>事件与片段索引] --> DS
        LD[LanDiscovery<br/>mDNS _quietsentry._tcp]
        DS --> LD
    end

    subgraph PC["Windows Console（Tauri 2，本期扩展）"]
        direction TB
        subgraph Rust["Rust Core"]
            DISC[discovery.rs<br/>mDNS 发现 3s 超时]
            PAIR[pairing.rs / cert_pin.rs<br/>配对与证书指纹 pin]
            TRANS[transport.rs<br/>HTTPS 请求与超时 1.5s]
            RDEV[real_device.rs<br/>/api/status /api/events 等]
            RECON[reconnect.rs<br/>退避 500ms×2^n 封顶 8s]
            MON[connection_monitor.rs（新增）<br/>2s 探测调度 / 阈值判定 / 样本环形缓冲]
            DIAG[diagnostics.rs（扩展）<br/>脱敏诊断包]
            NOTI[notifications.rs<br/>本地通知与冷却]
        end
        subgraph React["React + TypeScript UI"]
            OV[总览 Overview]
            CONN[连接监控 Connection]
            LOG[日志中心 Logs]
            DRW[设备详情抽屉]
        end
        DB[(SQLite 本地库<br/>设备/事件缓存/24h 降采样样本)]
    end

    DISC -. mDNS 发现 .-> LD
    Rust -- "HTTPS + 证书 pin + X-Auth-Token" --> DS
    MON --> TRANS --> RDEV
    MON --> RECON
    MON --> DB
    MON --> NOTI
    MON --> React
    React -- Tauri invoke / 事件订阅 --> Rust
    DIAG --> DB
```

**数据流向与「服务端逻辑」说明：**

- QuietSentry 没有中心服务端。**Android 的 `DeviceServer` 就是设备侧服务端**：负责鉴权（配对令牌）、提供状态/事件/媒体接口；**Windows Console 是纯客户端**，本期新增的只是客户端内部的「连接监控器（connection_monitor）」与视图层。
- 保留现有技术栈：Tauri 2 + React + TypeScript + Rust core + WebView2，不引入 Electron、不引入图表库（Demo 与产品图表均用原生 Canvas 2D 或 SVG 自绘，避免新增依赖与打包体积）。

### 4.2 组件职责

| 组件 | 位置 | 职责 | 本期改动 |
| --- | --- | --- | --- |
| `DeviceServer` | Android（已有） | 鉴权、状态/事件/媒体接口 | 不改接口（P1 再评估推送） |
| `real_device.rs` | Rust（已有） | 调 `/api/info`、`/api/status`、`/api/events` 等 | 复用；状态探测周期由 App 层调度改为 2 s |
| `connection_monitor.rs` | Rust（新增规划） | 2 s 调度单设备探测、RTT 统计、阈值判定、状态迁移、样本环形缓冲、日志事件生成 | 新增 |
| `reconnect.rs` / `reconnectStore.ts` | Rust + TS（已有） | 断连分类与退避策略 | 复用现有 `nextBackoff`，增加「低频恢复探测」阶段 |
| `connectionStore.ts` | TS（新增规划） | 多设备连接状态、指标、日志的内存状态与订阅 | 新增 |
| 总览 / 连接监控 / 日志中心 | React（新增规划） | 三视图 + 设备详情抽屉 | 新增 |
| `diagnostics.rs` | Rust（已有，扩展） | 汇总状态、样本、日志并做脱敏 | 扩展字段 |
| `notifications.rs` | Rust（已有） | Windows 本地通知、60 s 冷却去重 | 扩展异常类型 |

### 4.3 数据同步机制

1. **发现**：mDNS 收 `_quietsentry._tcp`（PC 侧 3 s 超时，超时后保留手动入口）→ 调 `GET /api/info` 读取 `port/tlsPort/tlsFingerprint/model/appVersion/hasOwner`。
2. **状态采集**：对每台已配对设备，每 2 s 调一次 `GET /api/status`（单设备串行，单请求超时 1500 ms，同一时刻最多 4 台设备并发探测），记录 RTT 与会话结果。
3. **事件增量**：首次进入时用 `GET /api/events?limit=50`；之后用 `since` 增量或用上一页 `nextCursor` 继续翻页；重连成功后强制走一次 `since=lastSeenEventAt` 补偿。
4. **媒体**：实时画面继续走 `/api/live`（MJPEG），不纳入本期状态轮询通道，避免视频流与状态探测互相拖累。

### 4.4 时序约束

- 状态轮询与 MJPEG 直播使用独立连接；直播的读超时（做断流重连）不与状态探测的超时口径混用。
- 所有阈值、周期、缓冲长度集中定义在 `config` 常量中（见 §5.3 与 §11.4），不在多个模块内各写一份。

---

## 5 接口规范

### 5.1 既有接口复用清单（Android `DeviceServer.kt`）

| 方法 | 路径 | 鉴权 | 用途 | 返回要点 |
| --- | --- | --- | --- | --- |
| GET | `/api/info` | 无 | 发现/设备身份 | `id`（配对指纹）、`name`、`model`、`appVersion`、`port`、`tlsPort`、`tlsFingerprint`、`mode`、`live`、`frameCached`、`hasOwner`、`lastEventAt`、`serverTime` |
| GET | `/api/status` | 令牌 | 链路探测与工况采集 | 22 字段，见 §5.2 |
| GET | `/api/events` | 令牌 | 事件增量/翻页 | `events[]`、`nextCursor`；参数 `limit`（受上限约束）、`type`、`since`、`before`、`deleted=1` |
| GET | `/api/thumbnail` | 令牌 | 事件缩略图 | JPEG；参数 `id` |
| GET | `/api/clip` | 令牌 | 事件片段回放 | `part=main|prev`；并发下载上限 2，超出返回 429 `clip_busy` |
| GET | `/api/snapshot` | 令牌 | 当前帧/最近帧兜底 | JPEG 或 404 |
| GET | `/api/live` | 令牌 | MJPEG 直播 | `multipart/x-mixed-replace`；帧头 `X-Timestamp`、`X-Person-Boxes` |
| POST | `/api/pair` | 配对码/公钥/邀请/恢复码 | 配对与授权 | `token`、`role`、`serverPublicKey`、`fingerprint`、`expiresAt`；错误 `missing_public_key`、`invalid_code`、`limit_reached`、`invalid_recovery` |
| POST | `/api/leave`、`/api/revoke` | 令牌 | 退出/撤销授权 | 成功/失败 JSON |
| POST | `/api/pause` | 令牌（Owner 校验） | 暂停/恢复采集状态查询 | Member/Guest 返回 403 `owner_required`；未确认不得显示成功 |
| POST | `/api/siren`、`/api/torch`、`/api/siren/stop`、`/api/torch/stop`、`/api/talk`、`/api/integration/disable` | 令牌 | 既有控制能力 | 本期监控页只展示结果，不新增控制 |
| GET/POST | `/api/integration` 等 | 令牌/集成凭据 | 第三方只读集成状态 | `integration` 布尔用于判断是否被第三方拉流 |

**鉴权头**：请求头 `X-Auth-Token: <token>`；对播放器类场景兼容 `?token=`（查询参数令牌不得出现在日志里）。错误体统一为 `{"error":"<code>"}`。

### 5.2 `GET /api/status` 响应字段与监控用途

| 字段 | 类型 | 含义 | 监控用途 / 阈值 |
| --- | --- | --- | --- |
| `mode` | string | 当前值守模式（如值守/仅记录/idle） | 卡片工况；`idle` + `stoppedReason≠none` 显示停止原因 |
| `battery` | number | 电量百分比 | < 20% 关注（降载阈值），< 10% 停止值守 |
| `charging` | boolean | 是否充电 | 低电量未充电时给「请接电」建议 |
| `thermal` | number | 热状态等级（0 正常 / ≥2 降载 / ≥3 停止） | ≥2「降载中」，≥3 结合 `stoppedReason=HEAT_STOP` 提示降温 |
| `storageFreeMb` | number | 存储剩余 MB | < 1024 MB：WARN「存储将满，事件可能被淘汰」 |
| `version` | string | App 版本 | 设备详情展示 |
| `watching` | number | 当前观看连接数 | 与 `maxViewers` 一起展示占用 |
| `maxViewers` | number | 最大观看连接数（当前为 5） | 达到上限时提示「并发已满」 |
| `grants` | number | 当前有效授权数 | 设备详情展示（上限 5） |
| `live` | boolean | 是否正在直播 | 卡片副文案 |
| `frameCached` | boolean | 是否有缓存帧 | 离线前可回退展示最近帧 |
| `lastEventAt` | number | 最近事件时间戳 | 重连补偿基准 `since` |
| `heartbeatAt` | number | 采集心跳时间戳（每 30 s 刷新；0 表示进程未值守） | `heartbeatAgeMs = serverTime - heartbeatAt`；> 60 s「采集疑似中断」WARN，> 180 s ERROR + 通知 |
| `throttled` | boolean | 是否降载运行 | 卡片工况「降载中」 |
| `stoppedReason` | string | 停止原因：`none/low_battery/low_battery_stop/heat/heat_stop/time_limit` | 停止类原因映射为明确文案与行动建议 |
| `paused` | boolean | 是否被 Owner 暂停 | 状态「已暂停」，不按离线处理 |
| `masked` | boolean | 是否隐私遮罩 | 状态「隐私遮罩」，不按离线处理 |
| `bitrateKbps` | number | 当前码率 | 相对近 60 s 中位数 < 50% 持续 10 s → 波动 WARN |
| `integration` | boolean | 第三方集成是否启用 | 码率低时辅助判断「可能被集成拉流占用」 |
| `serverTime` | number | 设备当前时间（ms） | 与 `heartbeatAt` 同源，用于计算心跳年龄，规避 PC 时钟偏差 |

### 5.3 心跳与阈值口径（本期唯一定义）

| 项 | 口径 |
| --- | --- |
| 状态轮询周期 | 2000 ms（一期实现为 3000 ms，本期统一调整为 2000 ms，与 PC 基线「增量事件 P95 ≤ 2.0 s」同量级） |
| 单次探测超时 | 1500 ms；超时计一次 miss |
| RTT 统计 | 一次成功探测的往返毫秒数；滚动窗口 60 s 计算 P50（展示）与连续超阈值次数（判定） |
| 抖动判定 | 满足任一：① 连续 3 次 RTT > 150 ms；② `bitrateKbps` 低于近 60 s 中位数 50% 且持续 ≥ 10 s。抖动为在线态的质量标记，不改变主状态 |
| 重连触发 | 连续 miss ≥ 2 → `reconnecting`，进入退避（0.5/1/2/4/8 s，封顶 8 s） |
| 离线判定 | 连续 miss ≥ 5 或自首次失败起离线时长 ≥ 15 s → `offline` |
| 低频恢复探测 | 自动重试满 10 次（约 55 s 窗口）仍未成功 → 保持 `offline`，改每 30 s 探测一次，永不放弃后台恢复 |
| 恢复判定 | 任一探测成功 → `online`；清零 attempt，记录累计离线时长并写恢复日志 |
| 采集心跳 | `heartbeatAt` 由设备每 30 s 刷新；`heartbeatAgeMs > 60 s` → 工况 `collect_stale`（WARN）；> 180 s → ERROR + 本地通知；`heartbeatAt = 0` 且 `mode=idle` → 视为设备未值守，显示停止原因而不报「采集异常」 |
| 数据缺失口径 | 探测失败期间显示最后一次成功样本并标注「数据截至 HH:mm:ss」，不允许把旧值伪装成实时值 |

### 5.4 状态字典（ConnectionState 与 DeviceCondition）

**连接主状态 `state`**（在一期 `crossStatus.ts` 的 10 个状态基础上新增 `connecting`、`reconnecting`）：

| state | 中文标签 | 触发条件 | 语义色 token | 主行动建议 |
| --- | --- | --- | --- | --- |
| `unknown` | 未知 | 初始未探测 | `--muted` | 重新发现或手动添加设备地址 |
| `discovering` | 发现中 | 正在 mDNS 发现/解析 | `--accent` | 等待结果，必要时改手动地址 |
| `unpaired` | 未配对 | 已发现但无有效令牌 | `--warn` | 输入设备配对码并核对指纹 |
| `connecting` | 连接中 | 首次握手/首次状态探测尚未返回 | `--accent` | 等待首次响应 |
| `online` | 在线 | 最近一次探测成功且未命中重连/离线条件 | `--ok` | 无需处理 |
| `reconnecting` | 重连中 | 连续 miss ≥ 2 且未达离线条件 | `--warn` | 显示第 n 次重试与倒计时，可手动立即重试 |
| `offline` | 离线 | 连续 miss ≥ 5 或离线 ≥ 15 s | `--danger` | 检查设备供电与局域网后重试 |
| `paused` | 已暂停 | `paused=true` | `--warn` | 在授权终端继续，或联系 Owner 在设备端恢复 |
| `masked` | 隐私遮罩 | `masked=true` | `--muted` | 由设备端解除遮罩，Console 不提供开关 |
| `auth_expired` | 授权过期 | 收到 401/403 或令牌过期 | `--danger` | 重新配对或由 Owner 重新授权 |
| `insecure` | 不安全 | 设备仅支持 HTTP 或证书指纹不匹配 | `--danger` | 改用 HTTPS + 证书 pin；指纹不一致时停止连接并核对 |
| `error` | 连接异常 | 其他未归类错误（含协议/MJPEG 分帧异常） | `--danger` | 查看错误码与日志，必要时导出诊断包 |

**在线态质量标记 `quality`**：`good`（默认）/ `jitter`（波动，见 §5.3）。

**设备工况 `condition`**（与 `state` 正交，取优先级最高的一项展示，全部写入详情）：

| condition | 触发字段 | 展示文案 | 行动建议 |
| --- | --- | --- | --- |
| `normal` | 无命中 | 采集正常 | 无 |
| `record_only` | `mode` 为仅记录模式 | 仅记录模式 | 无（说明不触发事件告警） |
| `throttled` | `throttled=true` | 降载中：已降低码率/帧率 | 提示「设备电量低或温度偏高，接电/降温可恢复」 |
| `collect_stale` | `heartbeatAgeMs > 60 s` | 采集疑似中断 | 检查设备端前台服务与省电策略 |
| `paused` | `paused=true` | 已被 Owner 暂停 | 在设备端恢复 |
| `masked` | `masked=true` | 隐私遮罩中 | 由设备端解除 |
| `heat_stop` | `stoppedReason=heat_stop` | 热保护停止 | 降温并接电后由设备端恢复 |
| `low_battery_stop` | `stoppedReason=low_battery_stop` | 低电量停止 | 接电后由设备端恢复 |
| `time_limit` | `stoppedReason=time_limit` | 达到限时自动停止 | 在设备端调整限时设置 |

### 5.5 新增 PC 端内部数据契约（不新增 Android API）

```ts
// 一次链路探测样本（内存环形缓冲 1800 点/设备 = 2s × 1h；SQLite 分钟级降采样保留 24h）
interface ConnectionSample {
  t: number;              // 采样时间（PC 本地毫秒）
  ok: boolean;            // 本次探测是否成功
  rttMs: number | null;   // 往返时延，失败为 null
  errorCode: string | null; // E_TIMEOUT / E_ROUTE_UNREACHABLE ...
  bitrateKbps: number | null;
  heartbeatAgeMs: number | null; // serverTime - heartbeatAt（设备时钟同源）
  battery: number | null;
  thermal: number | null;
  viewers: number | null; // watching / maxViewers
  paused: boolean;
  masked: boolean;
  throttled: boolean;
  stoppedReason: string;
}

// 连接日志（内存 5000 条/设备，24h 滚动；同时写入本地日志文件）
interface ConnectionLog {
  id: string;
  t: number;
  deviceId: string;
  level: "INFO" | "WARN" | "ERROR";
  category: "DISCOVERY" | "PAIR" | "TLS" | "HEARTBEAT" | "STREAM" | "EVENT" | "AUTH" | "STATE";
  code: string;           // 稳定原因码，如 E_RECONNECT_ATTEMPT / E_HEARTBEAT_STALE
  message: string;        // 已脱敏，可直接展示
}
```

> 契约均运行在 Console 内部（Rust 采集 → 通过 Tauri 事件推给前端），不改变 Android 任何接口；向后兼容已发布 APK。

### 5.6 错误码与原因码表

沿用一期 `crossStatus.ts` 错误目录：`E_AUTH_EXPIRED`、`E_PAIRING_REQUIRED`、`E_FINGERPRINT_MISMATCH`、`E_INSECURE_HTTP`、`E_ROUTE_UNREACHABLE`、`E_DEVICE_OFFLINE`、`E_CACHE_FULL`、`E_TIMEOUT`、`E_INTERNAL`。本期新增：

| 原因码 | 级别 | 触发 | 展示文案（三段式：发生了什么 + 可能原因 + 下一步） |
| --- | --- | --- | --- |
| `E_LINK_JITTER` | WARN | 抖动判定命中 | 链路出现波动。可能是 Wi-Fi 信号弱或同网段下载占满带宽。请靠近路由器或暂停大流量下载。 |
| `E_RECONNECT_ATTEMPT` | WARN | 进入第 n 次重试 | 连接中断，正在第 n 次重连（x 秒后重试）。 |
| `E_DEVICE_OFFLINE` | ERROR | 判离线（连续 5 次探测失败或离线超过 15 秒） | 设备已离线：连续 5 次探测失败或离线已超过 15 秒。可能是设备休眠、断电或离开局域网。请检查设备电源与 Wi-Fi 后重试。 |
| `E_HEARTBEAT_STALE` | WARN/ERROR | 心跳年龄超阈值 | 链路可达但采集心跳已 x 秒未刷新。可能是设备省电策略或前台服务被回收。请在设备端重新打开值守。 |
| `E_COND_THROTTLED` | WARN | `throttled=true` | 设备正在降载运行（低电量或高温）。接电或降温后可恢复原画质。 |
| `E_COND_HEAT_STOP` | ERROR | `stoppedReason=heat_stop` | 设备因过热停止值守。请降温并保持充电，在设备端恢复。 |
| `E_COND_LOW_BATTERY_STOP` | ERROR | `stoppedReason=low_battery_stop` | 设备因电量过低停止值守。请接电后在设备端恢复。 |
| `E_COND_PAUSED` | INFO | `paused=true` | 设备已被 Owner 暂停采集，恢复需在设备端本机确认。 |
| `E_COND_MASKED` | INFO | `masked=true` | 设备处于隐私遮罩状态，画面不会推送到 Console。 |
| `E_STORAGE_LOW` | WARN | `storageFreeMb < 1024` | 设备存储将满，旧事件可能被淘汰。 |
| `E_RECOVERED` | INFO | 离线后恢复 | 连接已恢复，本次离线 x 秒，错过 n 条事件。 |

---

## 6 异常处理机制

### 6.1 断连分类与重连策略

复用一期 `reconnectStore.classifyDisconnect` 的五类分类，并映射到本期动作：

| 分类 | 判定关键字/来源 | 自动重试 | 退避 | 界面行为 |
| --- | --- | --- | --- | --- |
| `network` | 连接拒绝、网络不可达、RST 等 | 是 | 500 ms × 2^min(n,4)，封顶 8 s；10 次后转 30 s 低频探测 | `reconnecting`，显示第 n 次与下次重试倒计时 |
| `timeout` | 读超时 / 1500 ms 探测超时 | 是 | 同上 | 同上 |
| `protocol` | MJPEG 分帧异常、`Content-Type` 异常 | 是 | 同上；先断开旧媒体连接再重建 | 卡片标「连接异常」，详情给恢复步骤 |
| `auth_expired` | 401 / 403 / `unauthorized` / `forbidden` | 否 | — | `auth_expired`，不自动重连，引导重新配对 |
| `tls` | 证书校验失败、握手失败、指纹不一致 | 否 | — | `insecure` 或 `error`，要求核对指纹后手动处理 |

**去抖原则**：短于 4 s 的瞬断（1 次 miss 后即恢复）只记 WARN 日志与卡片「波动」角标，不计入离线、不弹通知、不触发「错过事件」摘要超过实际新增的事件数。

### 6.2 数据丢失补偿

1. 重连成功（`online`）后，若离线期间 missed 探测次数 ≥ 2，向设备发起 `GET /api/events?since=<lastSeenEventAt>&limit=50`。
2. 若响应含 `nextCursor`，继续以 `before=nextCursor` 翻页直到无游标；拉取上限 500 条，超出只计数不落库。
3. 生成「错过事件」摘要卡：错过条数、时间范围、最近 3 条事件标题/时间/类型；点击跳转事件中心。
4. **边界**：不补发离线期间的 Windows 通知，不补回错过的视频（遵循 PC 基线「PC 断线期间不补回错过的视频」）。
5. 若拉取返回 401，转 `auth_expired`，不展示摘要。

### 6.3 安全校验

- **传输**：已配对设备只允许通过 HTTPS（8443–8462）并配合证书指纹 pin 通信；HTTP-only 设备进入 `insecure`，**不得发送令牌**（E_INSECURE_HTTP）。
- **指纹变化**：已 pin 的指纹与设备当前返回不一致 → `E_FINGERPRINT_MISMATCH`，立即停止自动重连，要求用户人工核对设备屏幕上的指纹。
- **令牌**：令牌只存 Windows Credential Manager / DPAPI（沿用一期），不写 SQLite、不写 localStorage、不写日志；`?token=` 查询形式仅用于播放器，Console 自身所有探测请求一律走 `X-Auth-Token` 头。
- **日志与诊断包脱敏**：导出前用正则扫描 `token`、`Bearer`、`Authorization`、`X-Auth-Token`、6 位配对码字段，命中即替换为 `***` 并在诊断包头部记录「已脱敏」。
- **权限**：暂停接口的 Owner 校验由设备端负责，Console 不把「Member 可以看到暂停按钮」等同于可执行；Member/Guest 的监控视图只读。
- **最小化**：监控样本与日志只在本机保存，不上传任何服务器；不采集画面内容，仅采集数值状态字段。

### 6.4 睡眠唤醒与多实例

- Windows 从睡眠恢复后：在 1 s 内对全部已配对设备触发一次立即探测，并写一条 `INFO` 日志「系统唤醒，重新探测 N 台设备」；若期间离线，按 §6.2 走补偿，摘要注记「睡眠期间可能错过事件」。
- 同一设备存在多个窗口视图时，由 Rust `connection_monitor` 单实例持有调度，前端只订阅事件，避免重复轮询放大设备压力。

### 6.5 设备端特殊工况的统一口径

`paused`、`masked` 优先于「离线」：只要状态接口可达且字段为真，主状态就是 `已暂停`/`隐私遮罩`，不判离线、不弹离线告警；`throttled`、`stoppedReason`、`heartbeatAgeMs` 作为工况展示在卡片副文案与详情中。

---

## 7 功能需求列表

### 7.1 P0 需求（本期交付范围）

| 编号 | 名称 | 需求说明与规则 | 验收标准 |
| --- | --- | --- | --- |
| PCM-FR-01 | 连接总览仪表盘（P0） | 顶栏全局状态胶囊（在线 x/y 或无设备/全部离线）；4 张 KPI 卡：① 在线设备（x/y）② 平均延迟 P50（ms，无在线设备显示「—」）③ 探测成功率（近 60 次成功数/60）④ 最近 24 h 事件数（取本地事件缓存）；每卡带 60 s 迷你曲线与状态副文案；首屏默认展开设备卡片网格 | 首屏 2 s 内可交互；KPI 数值与设备卡一致；无设备时展示空态与添加入口 |
| PCM-FR-02 | 设备连接状态卡片与指示器（P0） | 每台设备一张卡：名称/型号/角色、状态胶囊（色 + 图标 + 文字，不单靠颜色）、延迟 RTT、码率、电量、温度、最近心跳年龄、最近 60 次探测小方块条（成功 `--ok`、失败 `--danger`、无数据 `--line`）、波动/工况角标；点击卡片打开详情抽屉；卡片内提供「立即重试」图标按钮 | 各状态视觉与 5.4 字典一致；状态切换有 220 ms 过渡；「立即重试」在 100 ms 内给出按下态并在完成后更新卡片 |
| PCM-FR-03 | 实时链路曲线（P0） | 1 s 刷新；指标切换「延迟 ms / 码率 kbps / 心跳年龄 s」；时间窗 60 s（默认）/ 5 min / 15 min；阈值色带：延迟 150 ms 起 `--warn`、400 ms 起 `--danger`；显示当前值、P50、最大值；无数据时画基线网格与「等待样本」文案 | 60 s 窗口保留 30 点以上；切换指标/窗口 ≤ 100 ms 完成重绘；曲线不越出容器，高 DPI 屏幕不模糊 |
| PCM-FR-04 | 连接状态机与重连可视化（P0） | 横向状态条：`发现 → 配对 → 连接中 → 在线` 主干，旁支展示 `波动 / 重连中 / 离线` 与 `已暂停 / 隐私遮罩 / 授权过期`；高亮当前状态，已完成节点实色；右侧「最近状态迁移时间线」列出最近 10 条（时间、从→到、原因码、耗时）；重连中显示「第 n 次重试 · 下次 x 秒后」与进度环，附「立即重试」按钮 | 状态迁移与后端日志逐条一致；倒计时每秒更新；退避序列与 6.1 完全一致 |
| PCM-FR-05 | 实时日志中心（P0） | 级别筛选（全部/INFO/WARN/ERROR）、设备筛选、类别筛选（发现/配对/TLS/心跳/流/事件/鉴权/状态）、关键词搜索；自动滚动可暂停/恢复；单条点击展开详情（原因码、设备、时间、完整消息、建议）；支持复制单条与「复制当前筛选结果」（最多 500 条）；新日志滑入高亮 1.5 s | 5000 条日志下筛选 ≤ 200 ms、滚动流畅；空结果显示空态；导出/复制内容已脱敏 |
| PCM-FR-06 | 设备详情抽屉（P0） | 右侧抽屉 480 px：连接信息（主机、HTTP 端口、TLS 端口、证书指纹前 12 位、角色、发现方式 mDNS/手动、安全模式 HTTPS + pin）、`/api/status` 全量字段的中文解释、当前工况、最近事件 3 条、连接与状态迁移时间线；离线时标注「数据截至 HH:mm:ss」 | 点击卡片 1 次可达；Esc 关闭并把焦点还给来源卡片；打开时焦点落入抽屉 |
| PCM-FR-07 | 本地异常通知（P0） | 触发条件：离线 ≥ 15 s、`auth_expired`、`E_FINGERPRINT_MISMATCH`、`stoppedReason` 为 `heat_stop`/`low_battery_stop`、`heartbeatAgeMs > 180 s`；同一设备同一原因码 60 s 冷却去重；仅应用运行期间发送 Windows 本地通知，同时托盘图标显示异常徽标；通知点击打开对应设备详情 | 100 次故障注入中通知与冷却命中正确；通知内容不含敏感字段；应用未运行时无通知 |
| PCM-FR-08 | 重连后错过事件摘要（P0） | 按 §6.2 拉取并生成摘要卡（错过条数、时间范围、最近 3 条）；显示在总览顶部与设备详情；点击跳转事件中心对应筛选 | 构造离线 2 分钟并产生 3 条事件，恢复后摘要显示 3 条；无新增事件时不显示摘要卡 |
| PCM-FR-09 | 诊断包导出（P0） | 导出当前设备的：版本信息、连接信息（不含令牌/配对码）、最近 500 条日志、最近 180 个探测样本（6 分钟）、24 h 降采样摘要；格式 Markdown + 同名 JSON；生成前做脱敏扫描 | 对导出文件做敏感词扫描 0 命中；导出 500 条日志 ≤ 500 ms；文件名含设备名与时间戳 |
| PCM-FR-10 | 多设备总览与容量显示（P0） | 最多管理 5 台已授权设备、最多 4 路实时同屏（沿用一期口径）；设备超过 5 台时总览显示「已达设备上限」并禁用添加；同时探测上限 4 台，第 5 台排队并在第 5 台设备卡标注「排队中」 | 添加第 6 台收到明确拒绝；并发探测不超过 4；容量口径与 PRD-QuietSentry-PC.md §3.4 一致 |

### 7.2 P1 需求（三期之后首批迭代）

| 编号 | 名称 | 说明 |
| --- | --- | --- |
| PCM-FR-11 | 状态推送通道（P1） | 评估 Android 端新增 SSE/长连接推送 `/api/events/stream` 或复用 WebSocket，将 PC 轮询周期从 2 s 降为「推送为主 + 30 s 兜底探测」；必须向后兼容旧 APK（探测 404 时回退轮询） |
| PCM-FR-12 | 历史趋势（P1） | 24 h / 7 d 延迟与可用率趋势、CSV 导出、按天可用率条 |
| PCM-FR-13 | 跨网访问指引（P1） | 引导用户使用 WireGuard / Tailscale 等自有通道访问局域网设备；Console 只检测「本机是否在 VPN 网段」并提示，不内置服务器或账号 |
| PCM-FR-14 | 告警规则与免打扰（P1） | 用户自定义阈值（延迟/电量/温度）、免打扰时段、离线通知开关；延续本地通知边界 |
| PCM-FR-15 | 多设备编排与分组（P1） | 设备分组、分组总览、按分组切换同屏布局 |

### 7.3 P2 规划

| 编号 | 名称 | 说明 |
| --- | --- | --- |
| PCM-FR-16 | 可观测性插件 / 只读 API（P2） | 参考 KDE Connect 插件模型与 Uptime Kuma 推送方式，开放本机只读状态 API 与采集插件 |
| PCM-FR-17 | 预测性提醒（P2） | 基于 7 天抖动/温度趋势的「建议更换摆放或接电」提示；输入仅本机数值样本，不引入云端训练 |

---

## 8 体验提升（CX）

### 8.1 响应速度

- 状态变化可见时延 P95 ≤ 2.0 s（轮询周期 2 s + 渲染 < 100 ms）。
- 本地交互反馈（按下、loading、禁用、错误）P95 ≤ 100 ms。
- 视图切换（总览 / 连接监控 / 日志中心）≤ 150 ms，使用本地状态切换而非重新请求。
- 数字变化采用 150 ms 补间，禁止长时间滚动动画阻塞可读性；`prefers-reduced-motion` 下直接跳变。

### 8.2 视觉反馈

- 每个状态同时具备「颜色 + 图标 + 文案」三重编码（色弱用户可读）。
- 状态变化时卡片边框做一次 220 ms 的高亮脉冲；在线指示点 2 s 呼吸光环（尊重减少动效设置）。
- 在线态波动使用 `--warn` 角标与虚线描边，不把整张卡片染红，避免「一刀切」恐慌。
- 断线/离线卡片保留最后一次已知数据并显示「数据截至 HH:mm:ss」与人性化原因，禁止显示 0 或空白冒充实时值。

### 8.3 操作便捷性

- 总览 → 任意设备详情 1 次点击；详情抽屉内可直接「立即重试」「复制设备地址」「导出诊断包」。
- 键盘操作：`1/2/3` 切换三个视图，`J/K` 上下选择设备卡，`Enter` 打开详情，`Esc` 关闭抽屉/弹窗，`/` 聚焦日志搜索框。
- 错误文案采用三段式模板：「发生了什么 + 可能原因 + 下一步动作」，每一条都对应 §5.6 的原因码。
- 列表滚动、日志刷新时保持「新内容追加不跳动」，用户上翻阅读时自动暂停跟随。

### 8.4 从「可用」到「好用」的对照

| 场景 | 一期现状（可用） | 三期目标（好用） |
| --- | --- | --- |
| 打开 Console 第一眼 | 需要先点进设备列表或监控页 | 总览直接回答「在线 3/4、1 台波动、平均延迟 42 ms」 |
| 设备掉线 | 只显示「离线」 | 「离线 15 秒 · 连续 5 次探测超时 · 正在第 4 次重连 · 下次 4 秒后」+ 原因与建议 |
| 设备曾暂停/过热 | 与离线无法区分 | 「已被 Owner 暂停」「热保护停止 · 请降温接电」 |
| 排查偶发卡顿 | 无数据可查 | 60 s 延迟/码率曲线 + 最近 60 次探测小方块 + 日志检索 |
| 求助/反馈 | 口头描述 | 一键导出脱敏诊断包 |

---

## 9 功能扩展路线图

| 阶段 | 时间窗（相对本期） | 范围 | 退出条件 |
| --- | --- | --- | --- |
| P0 · 连接监控闭环（本期） | 第 1–2 周 | PCM-FR-01 ~ PCM-FR-10；总览、连接监控、日志中心三视图与设备详情抽屉；单文件 Demo 作为视觉基线 | §13 验收项全部通过；性能与安全指标实测达标 |
| P1 · 遥测深化与推送 | 第 3–6 周 | 状态推送通道（SSE/长连接，兼容旧 APK）、历史趋势图表（24 h/7 d）、告警规则与免打扰、VPN 通道指引、多设备分组 | 旧 APK 回退轮询通过；7 d 降采样数据完整；VPN 指引不影响无账号边界 |
| P2 · 生态与智能化 | 第 7 周起（季度规划） | 只读 API 与采集插件、预测性提醒、多机位编排模板 | 安全评审通过；不引入云依赖 |

> 后续功能（历史数据图表、多设备管理、告警推送等）均已在 P1/P2 给出编号与验收口径，不在 P0 提前实现。

---

## 10 UI / UX 规范

### 10.1 信息架构与布局

- **全局骨架**：左侧导航 240 px（品牌区 + 三个一级入口：`总览`、`连接监控`、`日志中心` + 底部版本信息）｜顶部栏 64 px（页面标题、全局状态胶囊、演示/操作按钮）｜内容区 12 列栅格，列间距 16 px，内边距 24 px，最大内容宽度 1440 px 居中。
- **总览页**：第一行 4 张 KPI 卡（等宽 3 列）；第二行左 8 列设备卡网格（2 列 × N 行）、右 4 列「实时链路曲线」；第三行「最新日志」预览列表（8 行）与「错过事件」摘要位（有摘要时置顶显示）。
- **连接监控页**：左侧 280 px 设备选择列表；右侧为主区：状态条（StateRibbon）→ 重连面板 → 连接信息与状态字段 → 状态迁移时间线。
- **日志中心页**：顶部吸顶筛选栏（级别胶囊、设备下拉、类别下拉、搜索框、自动滚动开关）→ 日志列表（虚拟滚动，行高 44 px）。
- **设备详情**：右侧 480 px 抽屉（`role="dialog"`，`aria-modal="true"`），宽度 ≤ 768 px 视口时变为全宽底部抽屉。
- **响应式断点**：≥1280 px 三列/两列布局；1024–1279 px 侧栏收窄为 84 px 图标导航、设备卡两列；<1024 px 侧栏折叠为顶部菜单按钮、全部单列，页面不出现横向滚动条。

### 10.2 设计 Token（沿用 Console 现有变量）

| 类别 | Token | 值 |
| --- | --- | --- |
| 背景 | `--bg` / `--surface` / `--surface-2` / `--surface-3` | `#000000` / `#151818` / `#1c2020` / `#232827` |
| 品牌强调 | `--accent` / `--accent-strong` / `--accent-soft` | `#20c6a8` / `#12a88e` / `#072a25` |
| 文本 | `--text` / `--text-2` / `--muted` | `#f5f7f6` / `#cbd3d0` / `#8c9793` |
| 描边 | `--line` / `--line-strong` | `#303736` / `#48524f` |
| 语义 | `--ok` / `--warn` / `--danger` | `#59d98c` / `#f4b860` / `#ff6b6b` |
| 圆角 | 卡片 / 控件 / 胶囊 | 16 px / 10 px / 999 px |
| 阴影 | `--shadow` | `0 20px 50px rgba(0,0,0,.42)` |
| 间距 | 4 / 8 / 12 / 16 / 24 / 32 | px |
| 字体 | `font-family` | `system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif` |
| 数字 | `font-variant-numeric` | `tabular-nums`（所有指标、时间、倒计时） |
| 字号 | display / h1 / h2 / body / small / micro | 28/700 · 24/700 · 18/650 · 15/1.55 · 13 · 12 |
| 动效 | fast / base / ease | 150 ms / 220 ms / `cubic-bezier(.2,0,0,1)` |
| 无障碍 | 焦点环 / 触控目标 | `3px solid var(--accent)`，offset 3px / 最小 44×44 px |

### 10.3 关键组件规范

| 组件 | 结构与尺寸 | 状态与交互 |
| --- | --- | --- |
| **KPI 数据卡** | 高 128 px；标题 13 px `--muted`；数值 28 px 700 tabular；单位 13 px；右上角趋势箭头；底部 60 s 迷你曲线（高 32 px，Canvas） | 默认无边框高亮；数值变化 150 ms 补间；无数据时显示「—」与说明 |
| **连接状态指示器（ConnectionBadge）** | 胶囊：8 px 状态点 + 16 px 图标 + 13 px 文案；`online` 光环 2 s 呼吸；`reconnecting` 旋转图标；`offline` 静态实心点 | 颜色 + 图标 + 文字三重编码；状态变更时 220 ms 高亮相位 |
| **设备卡（DeviceCard）** | 最小高 196 px；头部：名称 18 px + 型号 12 px `--muted` + 角色徽标；中部三列指标（延迟/码率/电量，标签 12 px、值 20 px tabular）；底部 60 格 uptime 条（每格 4×12 px，间隙 2 px）与「最近心跳 x 秒前」 | 整卡可点击（键盘 Enter 等同点击）；hover 边框 `--line-strong`；异常卡片顶边 3 px 语义色条 |
| **实时曲线（TelemetryChart）** | 高 220 px Canvas 2D，按 `devicePixelRatio` 缩放；横轴最近 N 秒，纵轴自动取 [0, 1.25×最大值]；网格线 `--line`；阈值带：`--warn` 12% 透明、`--danger` 12% 透明；右上角当前值 20 px tabular | 支持指标切换与时间窗切换；失去焦点时暂停重绘；`prefers-reduced-motion` 时不做过渡动画 |
| **状态机条（StateRibbon）** | 高度 72 px；节点为 28 px 圆点 + 12 px 标签；主干四节点等距连线；旁支节点在第二行 | 当前节点外环 `--accent` 高亮；已过节点实色，未达节点描边；支持横向滚动 |
| **日志列表（LogList）** | 行高 44 px；列：时间 12 px 等宽 `--muted`｜级别徽标（INFO `--accent-soft`/`--accent`，WARN `--warn` 12% 底，ERROR `--danger` 12% 底）｜设备名｜类别｜消息（单行截断） | 新日志 1.5 s 高亮滑入；hover 显示「详情/复制」；点击行打开详情弹层；键盘上下移动焦点 |
| **设备详情抽屉（Drawer）** | 宽 480 px；标题栏 64 px（设备名 + 状态胶囊 + 关闭按钮）；内容分区：连接信息 / 运行状态 / 最近事件 / 迁移时间线；底部固定操作条「立即重试 · 复制地址 · 导出诊断包」 | 焦点陷阱；Esc 关闭；遮罩 `rgba(0,0,0,.6)`；关闭后焦点回到触发卡片 |
| **模拟控制条（仅 Demo）** | 顶部栏右侧的「演示控制」分组：模拟断网、模拟高延迟、恢复全部、自动波动开关 | 仅在 Demo 中出现，产品中不实现；用于评审时手动触发状态切换 |

### 10.4 状态文案模板

| 场景 | 标题（≤10 字） | 副文案（≤30 字） | 主操作 |
| --- | --- | --- | --- |
| 在线 | 在线 | 延迟 32 ms · 码率 1.2 Mbps | 查看详情 |
| 波动 | 在线 · 波动 | 最近 3 次延迟偏高，画面可能卡顿 | 查看日志 |
| 重连中 | 重连中 · 第 3 次 | 2 秒后重试；已离线 6 秒 | 立即重试 |
| 离线 | 离线 | 连续 5 次探测失败或离线超过 15 秒，正在低频重试 | 检查设备与网络 |
| 已暂停 | 已暂停 | 由 Owner 在设备端暂停，恢复需本机确认 | 查看详情 |
| 隐私遮罩 | 隐私遮罩 | 设备端已遮罩，画面不会被拉取 | 查看详情 |
| 授权过期 | 授权过期 | 令牌失效，请重新配对 | 重新配对 |
| 采集异常 | 采集疑似中断 | 链路正常，但心跳 72 秒未刷新 | 去设备端检查 |

### 10.5 无障碍与国际化

- 所有图标按钮必须有 `aria-label`；动态状态区域使用 `aria-live="polite"`，告警使用 `role="alert"`。
- 正文对比度 ≥ 4.5:1，大字与图形 ≥ 3:1；不以颜色作为唯一区分手段。
- 支持 100%–200% 浏览器缩放不出现内容裁切；表格与卡片在窄视口重排为单列。
- 尊重 `prefers-reduced-motion: reduce`：关闭呼吸光环、滑入、数值补间与倒计时进度动画。
- 文案全部简体中文；技术字段名（如 `heartbeatAt`）只在详情抽屉的「原始字段」折叠区出现，主界面一律使用中文标签。

---

## 11 非功能性需求

### 11.1 性能

| 编号 | 指标 | 阈值 | 说明 |
| --- | --- | --- | --- |
| NFR-PCM-01 | 状态轮询周期与单次超时 | 2000 ms / 1500 ms | 同一设备串行探测，同一时刻最多 4 台设备并发 |
| NFR-PCM-02 | 状态变化可见时延 | P95 ≤ 2.0 s | 从设备端状态变化到总览可见 |
| NFR-PCM-03 | 冷启动到总览可交互 | P95 ≤ 2.0 s（30 次） | 与 PC 基线 NFR-01 同口径 |
| NFR-PCM-04 | 轮询资源开销 | 4 台设备平均 CPU ≤ 1%，工作集增量 ≤ 80 MB | 2 s 节奏下测 30 分钟 |
| NFR-PCM-05 | 24 h 长稳 | 内存增长 ≤ 50 MB，0 崩溃，0 连接泄漏 | 隔离环境 + 模拟设备 |
| NFR-PCM-06 | 日志与列表性能 | 5000 条筛选 ≤ 200 ms；列表滚动 ≥ 55 fps | 虚拟滚动 |
| NFR-PCM-07 | 图表重绘 | 单帧 ≤ 8 ms | Canvas 2D，60 s 窗口 30–1800 点 |
| NFR-PCM-08 | 诊断包导出 | 500 条日志 + 180 样本 ≤ 500 ms | Markdown + JSON |

### 11.2 安全与隐私

| 编号 | 要求 |
| --- | --- |
| NFR-PCM-S1 | 默认本地直连，无账号、无云中继、无遥测上报；监控样本与日志仅落本机 |
| NFR-PCM-S2 | 已配对设备强制 HTTPS + 证书指纹 pin；HTTP-only 设备显示不安全且不发送令牌 |
| NFR-PCM-S3 | 令牌仅存 Windows Credential Manager/DPAPI；SQLite、localStorage、日志、诊断包、崩溃转储中 0 明文令牌与配对码 |
| NFR-PCM-S4 | 日志与诊断包统一脱敏；导出前二次扫描，命中敏感模式即中止并提示 |
| NFR-PCM-S5 | 指纹变化、令牌撤销（401/403）立即停止访问并清除界面敏感状态；不自动重试 |
| NFR-PCM-S6 | 前端仅通过 Tauri IPC 调用白名单命令；不开放任意 shell、任意文件系统或网络访问能力 |

### 11.3 兼容性与可靠性

- 操作系统：Windows 10 22H2 x64 与 Windows 11 x64；WebView2 当前稳定版。其余平台沿用 PC 基线（P2）。
- 最低分辨率 1366×768 可完整使用；1024×768 下侧栏折叠、单列无横向溢出。
- 设备端兼容：现有已发布 Android APK（不新增接口依赖）；`tlsPort=0` 的 HTTP-only 设备走 `insecure` 状态提示。
- 网络异常：断网、睡眠唤醒、路由器重启、AP 隔离、mDNS 丢包均应可恢复或给出人工入口；手动地址入口始终保留。
- 稳定性：100 次连续断连-重连注入 0 崩溃、0 未关闭连接（对照 PC 基线 NFR-12）。

### 11.4 数据保留

| 数据 | 位置 | 保留策略 |
| --- | --- | --- |
| 实时探测样本 | 内存环形缓冲 | 每设备 1800 点（2 s × 1 h）；重启不恢复 |
| 分钟级降采样 | SQLite | 每设备 1440 点（24 h），按 1 min 聚合均值/最大值 |
| 连接日志 | 内存 + 本地日志文件 | 每设备 5000 条或 24 h 滚动（先到为准） |
| 事件缓存 | 沿用一期 | 不因本期改变 |
| 确定性常量 | Rust/TS 共享配置 | 统一常量：`POLL_MS=2000`、`PROBE_TIMEOUT_MS=1500`、`JITTER_RTT_MS=150`、`OFFLINE_MS=15000`、`OFFLINE_MISS=5`、`RECONNECT_MAX_ATTEMPTS=10`、`STALE_PROBE_MS=30000`、`HEARTBEAT_WARN_MS=60000`、`HEARTBEAT_ERROR_MS=180000`、`BACKOFF_BASE_MS=500`、`BACKOFF_MAX_MS=8000` |

---

## 12 测试用例建议

| 编号 | 类型 | 场景与步骤 | 预期结果 |
| --- | --- | --- | --- |
| TC-01 | 功能 | 启动 Console，局域网内有 1 台已配对设备在线 | 总览 2 s 内显示「在线 1/1」，延迟/码率/电量/心跳年龄有值，设备卡进入 `online` |
| TC-02 | 异常 | 关闭路由器 mDNS 或阻断 UDP 5353，点击发现 | 3 s 后超时，显示「未发现设备」并给出手动输入 IP+端口入口 |
| TC-03 | 安全 | 替换设备证书后重连 | 状态 `insecure`/`error`，原因 `E_FINGERPRINT_MISMATCH`，不自动重连、不发送令牌 |
| TC-04 | 异常 | 设备在 5 次探测内恢复（1–2 次 miss） | 卡片短暂出现「波动」角标 + WARN 日志，不弹通知，状态回 `online`，无「错过事件」卡 |
| TC-05 | 功能 | 模拟延迟持续 180 ms 超过 6 s | 卡片出现「波动」角标，实时曲线触碰 150 ms 阈值带，日志含 `E_LINK_JITTER` |
| TC-06 | 功能 | 断网 8 s：观察重连过程 | 连续 2 次 miss 进入 `reconnecting`，倒计时依次 0.5/1/2/4 s，恢复后记 `E_RECOVERED` 与离线时长 |
| TC-07 | 边界 | 持续断网 20 s | ≥15 s 或 miss ≥5 判 `offline`，发 1 次本地通知；同原因 60 s 内不重复通知 |
| TC-08 | 边界 | 持续断网 90 s 后恢复 | 10 次重试后转 30 s 低频探测（界面注明「已转为低频探测」）；恢复后自动回 `online` |
| TC-09 | 安全 | 设备端撤销令牌（Owner 踢出） | 探测 401 → `auth_expired`，停止自动重连，引导重新配对 |
| TC-10 | 功能 | 设备端 Owner 暂停采集 | 主状态 `已暂停`，不判离线、不弹离线告警；Member 视角同样显示已暂停 |
| TC-11 | 功能 | 设备端开启隐私遮罩 | 主状态 `隐私遮罩`，卡片显示遮罩文案，不拉取快照 |
| TC-12 | 功能 | 设备端热保护停止（`stoppedReason=heat_stop`） | 工况 `热保护停止`，发本地通知，详情给「降温并接电」建议 |
| TC-13 | 功能 | 链路正常但停止 `CaptureService`（不再刷新 `heartbeatAt`） | 超过 60 s 工况 `采集疑似中断`（WARN），超过 180 s 升级 ERROR + 通知；主状态仍 `online` |
| TC-14 | 功能 | 离线期间设备产生 3 条事件后恢复 | 恢复后生成「错过 3 条事件」摘要卡，时间范围与最近 3 条正确，点击跳转事件中心 |
| TC-15 | 功能 | 日志中心按 ERROR + 关键词筛选并复制 | 结果与筛选一致，空结果有空态；复制文本 ≤500 条且不含令牌/配对码 |
| TC-16 | 安全 | 导出诊断包并做敏感词扫描（token/Bearer/Authorization/配对码） | 0 命中；文件含版本、连接信息、500 条日志与 180 样本 |
| TC-17 | 边界 | 已添加 5 台设备后尝试添加第 6 台 | 明确拒绝并提示上限；完成第 6 台之前已有 4 路视频，界面不创建第 5 路 |
| TC-18 | 无障碍 | 仅键盘操作：1→J→Enter→Esc→/ 输入关键词 | 全流程可达；焦点可见；抽屉关闭后焦点回到原卡片 |
| TC-19 | 兼容 | 1366×768、1024×768、1920×1080 与 200% 缩放 | 无横向滚动条、无遮挡、卡片重排正确 |
| TC-20 | 功能 | Demo 在断网环境用 Chrome/Edge/Firefox/Safari 打开 | 无外链请求；数据波动、状态切换、日志筛选、详情弹窗均可用 |

---

## 13 验收与交付物

### 13.1 文档验收

- 每条 PCM-FR 均有说明、规则与可验证的验收标准；P0/P1/P2 边界清晰无冲突。
- 阈值、周期、超时、状态字典、原因码全文唯一口径，与实现常量表（§11.4）一致。
- 架构图、时序图、接口清单与仓库代码事实一致（端口、字段名、枚举值均可回溯到源文件）。
- 竞品事实标注来源与日期，商业条款不引用未经核实的价格。

### 13.2 Demo 验收

- 单文件 `.html`，无任何外部 CDN、字体、脚本、图片链接；离线双击可打开。
- 包含：核心监控数据卡片（4 张 KPI）、连接状态指示器与设备卡、实时曲线（Canvas）、状态机与重连进度、模拟日志列表与筛选、设备详情弹窗/抽屉、演示控制（模拟断网/高延迟/恢复）。
- 通过原生 JS 模拟数据波动与状态切换，状态变化有过渡动画，支持 `prefers-reduced-motion`。
- 简体中文界面与中文代码注释；语义化标签与基本 ARIA。

### 13.3 交付物

| 交付物 | 路径 |
| --- | --- |
| 三期 PC 端监控 PRD | `docs/16-PC端监控PRD.md` |
| 单文件交互式 Demo | `docs/PRD-QuietSentry-PC-MONITOR-DEMO.html` |
| 文档索引登记 | `docs/README.md` |

### 13.4 验证声明

- 本任务为文档与原型 Demo 交付：已对 Demo 做离线打开、无外链、脚本语法与无头浏览器渲染自检（见任务处理结果）。
- 真机联动、Windows 本地通知、性能与长稳指标属于后续实施任务（见「本次回写」派生子任务）的验收范围，本文档不声称已实测。

---

## 14 风险与开放问题

| 风险/问题 | 影响 | 应对 | 状态 |
| --- | --- | --- | --- |
| 轮询周期从 3 s 缩短到 2 s 增加设备端连接数（`MAX_CLIENTS=32`） | 5 台设备共 2.5 次/秒短连接，设备端压力可控但需实测 | 单设备串行、单请求 1.5 s 超时、最多 4 台并发；P1 以 SSE 推送替代 | 待实施阶段实测 |
| 部分老旧手机在息屏省电下 mDNS 广播失效 | 自动发现失败 | 手动 IP+端口兜底；详情显示发现方式 | 沿用一期策略 |
| 设备端心跳为 30 s 刷新，60 s 阈值仅 2 个周期，偶发延迟可能误报 | 误报「采集疑似中断」 | 60 s 只记 WARN 角标，180 s 才升级 ERROR 与通知 | 已定义 |
| PC 与设备时钟不一致 | 心跳年龄失真 | 使用 `serverTime - heartbeatAt`（同源设备时钟）计算 | 已消除 |
| Canvas 在高 DPI 与窗口缩放下的模糊 | 视觉质量 | `devicePixelRatio` 缩放 + 监听 resize 重算 | Demo 已验证 |
| 日志/样本长期增长 | 存储与内存 | 内存环形缓冲 + 24 h 降采样 + 5000 条滚动 | 已定义 |
| 是否需要 Android 端配合改动 | 工期 | P0 零 Android 改动；P1 推送通道须兼容旧 APK | 已确认 |

---

## 15 来源

### 竞品与官方资料

- GitHub 仓库元数据（Stars/许可证/语言，2026-12-17 经 GitHub REST API 查询）：
  - https://github.com/Genymobile/scrcpy
  - https://github.com/barry-ran/QtScrcpy
  - https://github.com/KDE/kdeconnect-android 、 https://github.com/KDE/kdeconnect-kde
  - https://github.com/DeviceFarmer/stf
  - https://github.com/rustdesk/rustdesk 、 https://github.com/rustdesk/rustdesk-server
  - https://github.com/henrygd/beszel
  - https://github.com/louislam/uptime-kuma
  - https://github.com/netdata/netdata
  - https://github.com/nicolargo/glances
- KDE Connect 端口与协议行为：KDE UserBase Wiki（KDEConnect 故障排查页）、oss-security 关于 CVE-2020-26164 的协议说明（2020-10-13）
- STF 架构（Provider/Application 分层、ZeroMQ + Protobuf）：DeviceFarmer/stf README 与 LINE Engineering 的 STF 架构介绍（2021-01-08）
- Beszel 架构（Hub/Agent、SSH 与 WebSocket 通道、45876 端口）：beszel.dev 文档与公开评测
- scrcpy 特性与延迟数字：scrcpy README（v3.3.1 / v4.1）

### 本仓库实现依据

- `docs/PRD-QuietSentry.md`（Android 产品基线）
- `docs/PRD-QuietSentry-PC.md`（一期 PC Console 需求与 NFR 口径）
- `docs/14-AI增强PRD.md`、`docs/15-AI值守实现说明.md`（二期 AI 值守）
- `docs/13-AI监控GitHub调研.md`（调研文档写法参照）
- `docs/evidence/t06349-brand/quietsentry-brand.json`、`console/src/styles.css`（设计 token）
- `app/src/main/java/com/quietsentry/app/DeviceServer.kt`（端口、路由、鉴权头、`/api/status` 字段）
- `app/src/main/java/com/quietsentry/app/GuardState.kt`、`PowerGuard.kt`（`heartbeatAt` 30 s 刷新、`stoppedReason` 枚举）
- `app/src/main/java/com/quietsentry/app/LanDiscovery.kt`（`_quietsentry._tcp`）
- `console/src/crossStatus.ts`、`reconnectStore.ts`、`realDeviceStore.ts`、`App.tsx`（状态字典、错误码、退避公式、3 s 轮询现状）

---

## 附录 A：Demo 元素与需求映射

| Demo 元素 | 对应需求 |
| --- | --- |
| 顶栏全局状态胶囊 | PCM-FR-01 |
| 4 张 KPI 数据卡（在线设备/平均延迟/探测成功率/24 h 事件数） | PCM-FR-01 |
| 设备卡（状态指示器、延迟/码率/电量、60 格 uptime 条、心跳年龄） | PCM-FR-02 |
| 实时延迟/码率曲线（Canvas，阈值色带，当前值） | PCM-FR-03 |
| 状态机条、重连倒计时面板与迁移时间线 | PCM-FR-04 |
| 日志中心（级别/类别筛选、搜索、自动滚动暂停、单条详情） | PCM-FR-05 |
| 设备详情抽屉（连接信息、全量状态字段、最近事件） | PCM-FR-06 |
| 演示控制（模拟断网/高延迟/恢复全部/自动波动） | 仅用于验证 PCM-FR-04/07 的状态切换与日志流 |
| 演示通知条（顶部 Toast，模拟本地通知） | PCM-FR-07 |