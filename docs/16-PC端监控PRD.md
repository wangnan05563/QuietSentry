# QuietSentry 三期 · PC 端监控产品需求文档

> 版本：v1.3（内部评审定稿 · 架构口径与实现状态对齐）
> 日期：2026-12-18
> 任务号：T09025（v1.0 初稿 / v1.1 评审修订 / v1.2 二次评审核对既有代码契约 / v1.3 对齐仓库实际实现与遗漏清单）
> 关联基线：[`PRD-QuietSentry.md`](PRD-QuietSentry.md)（Android 摄像头端）、[`PRD-QuietSentry-PC.md`](PRD-QuietSentry-PC.md)（一期 PC Console）、[`14-AI增强PRD.md`](14-AI增强PRD.md)（二期 AI 值守）、[`PRD-QuietSentry-PC-MONITOR-DEMO.html`](PRD-QuietSentry-PC-MONITOR-DEMO.html)（配套单文件离线 Demo）
> 修订记录：评审发现与逐条处置见附录 B（含 v1.1 修订记录、v1.2 二次评审核对记录 F-13~F-33 与 v1.3 实现状态对齐记录）；实现核对与遗漏开发清单见附录 C（关联待办 T09161~T09169）。

## 0 一页结论

**一句话：** 三期把 PC Console 从「能看画面」升级为「能感知连接健康、也能用本机摄像头当监控源」的监控中枢——以设备心跳为主线，把连接状态、链路指标、异常日志和恢复路径集中到一屏，让断线**可解释、可恢复、可追溯**；同时让 PC 电脑的摄像头成为一个可被本机、安卓端和其他 PC 观看端接入的局域网相机节点。

四个必须同时成立的产品判断：

1. **连接状态是一等公民，不是隐藏在「诊断」里的附录。** 用户的第一个问题永远是「现在能不能看到」，所以总览页首屏先回答「几台在线、哪台异常、为什么、下一步做什么」，实时画面与事件退居其次。
2. **坚持本地直连，不新增云端中继与账号。** 三期完全复用现有局域网能力（mDNS `_quietsentry._tcp`、HTTPS 8443–8462、配对令牌与证书指纹、`/api/status` 心跳字段）；**不引入云端服务端组件**。PC 摄像头节点是 Console 内置的本机局域网服务（仍由本机进程承载、用户可一键停用并释放相机），跨网访问只做「自带 VPN 通道（WireGuard/Tailscale）」的引导，不内置中继服务器。
3. **状态优先于数字。** 每个指标都必须有阈值、有语义色、有一句「我该怎么办」；任何异常不允许以沉默或一个孤立的「离线」二字收场。
4. **PC 既是监控中心，也可以成为被监控源。** 启用 PC 摄像头后，本机可直接预览，并把该摄像头作为一个 QuietSentry 相机节点暴露在局域网：已安装的安卓 App 与其它 PC Console **无需任何客户端改动**即可通过 mDNS、`quietsentry://pair` 扫码或手动地址 + 配对码接入观看，复用既有相机端 API 子集（`/api/info`、`/api/status`、`/api/live`、`/api/snapshot`、`/api/camera*`、`/api/pair`、`/api/pause` 等）——为此节点必须严格对齐既有客户端的指纹、配对与遮罩语义（§5.7.1、§6.3）。

P0 范围：连接总览仪表盘、设备连接状态卡片与指示器、延迟/码率实时曲线、连接状态机与重连可视化、实时日志中心、设备详情抽屉、本地异常通知、重连后「错过事件」摘要、脱敏诊断包导出；**PC 摄像头本机采集与预览、PC 摄像头节点服务（mDNS + HTTPS + 配对码）、安卓/PC 远程观看接入、远程数字变焦与暂停（本机确认恢复）、与连接监控融合**。

P0 不做：云端中继、账号登录、跨网段自动穿透、长期（>24 小时）历史趋势存储、AI 预测性维护、对 Android 采集主流程及已发布 APK 的任何改动；PC 摄像头 P0 不做音频采集/双向对讲、警报器/手电筒、RTSP/HDMI 采集卡、云台 PTZ、多摄像头同时预览（P1）与本地事件录像（P1）。

---

## 1 背景与目标

### 1.1 现状（以仓库实现为准）

QuietSentry 当前已具备一条完整的本地监控闭环，三期只做 PC 端的「连接监控层」，以下事实全部来自仓库代码与既有文档：

| 端 | 已落地能力 | 依据文件 |
| --- | --- | --- |
| Android 设备端 | HTTP 服务端口 8080–8099、HTTPS 服务端口 8443–8462；除 `/api/info`、`/api/pair` 外一律要求配对令牌（请求头 `X-Auth-Token`，播放器可用 `?token=`）；mDNS 注册 `_quietsentry._tcp`；`MAX_VIEWERS=5`、`MAX_CLIP_DOWNLOADS=2`、`MAX_CLIENTS=32` | `app/.../DeviceServer.kt`、`LanDiscovery.kt` |
| Android 状态面 | `GET /api/status` 实际返回 **21 个字段**（含 `camera` 对象）：`mode/battery/charging/thermal/storageFreeMb/version/watching/maxViewers/grants/live/frameCached/lastEventAt/heartbeatAt/throttled/stoppedReason/paused/masked/bitrateKbps/integration/camera/serverTime`；`heartbeatAt` 每 30 秒由 `CaptureService` 刷新；`stoppedReason` 枚举 `NONE/LOW_BATTERY/LOW_BATTERY_STOP/HEAT/HEAT_STOP/TIME_LIMIT`；`camera` 含 `running/lens/lenses/canSwitch/zoom/zoomMin/zoomMax/zoomSupported/zoomSteps` | `DeviceServer.kt`、`GuardState.kt`、`PowerGuard.kt`、`CameraControls.kt` |
| Android 镜头控制面 | `GET /api/camera`、`POST /api/camera/switch`（`{"lens":"front|back|external"}`）、`POST /api/camera/zoom`（`{"ratio":2.0}`）；错误 `bad_json/bad_lens/lens_unavailable/not_running/bad_zoom/zoom_unavailable/zoom_out_of_range` | `DeviceServer.kt`、`CameraControls.kt` |
| Android 观看端 | 已有完整观看端：`DeviceHttp`（手写 HttpURLConnection，零第三方依赖）、`LiveStreamer`（MJPEG 拉流与重连）、`LiveViewActivity`（观看/镜头切换/变倍/暂停/快照）、`DeviceListActivity`（局域网发现、扫码/手动配对、多路网格）；扫码依赖 `quietsentry://pair?host=&port=&code=&fp=` 四参数（缺一即失效），扫码后强校验 `payload.fp == /api/info.id`；配对失败会自动带 `recoveryCode=<同一码>` 重试一次；只要对端实现 QuietSentry 相机端 API 即可接入 | `DeviceHttp.kt`、`LiveStreamer.kt`、`LiveViewActivity.kt`、`DeviceListActivity.kt`、`ScanPairActivity.kt`、`PairingQr.kt`、`TlsTrust.kt` |
| 事件面 | `GET /api/events` 支持 `limit/since/before` 与游标 `nextCursor`；`/api/thumbnail`、`/api/clip?part=main|prev`、`/api/snapshot`（响应头 `X-Timestamp`）、`/api/live?quality=main|sub|auto`（MJPEG，边界 `quietsentry-frame`，帧头带 `X-Timestamp`、`X-Person-Boxes`） | `DeviceServer.kt` |
| Windows Console | Tauri 2 + React + TypeScript + Rust core + WebView2；Rust 侧已有 `discovery/transport/reconnect/pairing/real_device/pause/security/stream` 等模块；前端已有统一状态 `crossStatus.ts`（`unknown/discovering/unpaired/online/offline/paused/masked/auth_expired/insecure/error`）与错误码目录 `E_*`；状态轮询 3000 ms；断连退避 `500ms × 2^min(attempt,4)`（0.5/1/2/4/8 s 封顶），`auth_expired` 与 `tls` 类错误停止自动重连。**现状要点**：`real_device.rs` 全部 HTTP 请求走 `curl --insecure`，`cert_pin.rs` 仅对前端传入的 expected/observed 做字符串比对，无真实 TLS 证书校验；`DeviceStatus` 结构体仅 18 个字段（缺 `version`、`lastEventAt`、`camera`）；`reconnectStore.classifyDisconnect` 把 403 也归为 `auth_expired` | `console/src/crossStatus.ts`、`reconnectStore.ts`、`realDeviceStore.ts`、`App.tsx`、`streamStore.ts`、`real_device.rs`、`cert_pin.rs` |
| Windows 摄像头能力 | Console 目前**没有任何摄像头采集或相机服务端模块**（`Cargo.toml` 无摄像头/视频编解码 crate，`lib.rs` 无相关命令）；本机摄像头采集与 PC 相机节点均为本期新增（§5.7、§7.2） | `console/src-tauri/Cargo.toml`、`src/lib.rs` |

**当前缺口（用户原话归纳）：**

- 状态散落在设备管理、监控页、设置页，没有一个「一眼看完所有设备连接健康」的总览。
- 设备从在线变离线时，用户只能看到「离线」两个字：无法区分是 Wi-Fi 抖动、设备被 Owner 暂停、隐私遮罩、热保护停止、低电量停止、令牌过期还是被第三方集成拉走带宽。
- 只有「当前值」，没有时间维度：没有延迟、码率、心跳年龄的曲线，也没有「最近 60 次探测」这种可回溯的可用率记录。
- 没有连接日志，也没有一键导出诊断包；排查问题靠口口相传。
- **PC 电脑自带摄像头处于闲置状态**：家里没有旧手机或临时需要补一个机位时，Console 只能看手机，不能把 PC 摄像头当作监控源，也不能让手机/另一台 PC 远程观看它。

> 评审口径说明：`console/src-tauri/src/stream.rs` 的 `build_mjpeg_endpoint` 与单测曾生成不存在的 `/api/stream/{main|sub}.mjpeg`、Content-Type 边界写成 `--qs-frame`，前端 `streamStore.ts` 的解析边界写为 `qs-frame`，与 Rust 解析器及 Android 服务端的 `quietsentry-frame` 不一致。该既有缺陷记为 F-03（附录 B），**已于 v1.2 随本任务修复**：`stream.rs` 改为生成 `https://host:port/api/live?quality={main|sub|auto}`、Content-Type 为 `multipart/x-mixed-replace; boundary=quietsentry-frame`；`streamStore.ts` 同步边界为 `quietsentry-frame`；两端单测已更新并通过。

### 1.2 目标与衡量

| 编号 | 目标 | 现状基线 | 三期目标值 | 测量方法 |
| --- | --- | --- | --- | --- |
| G-01 | 断线可解释率：离线/异常状态带有明确原因码、语义色与恢复建议 | 仅统一状态标签，无原因细分 | ≥ 95% 的状态迁移命中原因码表 | 100 次故障注入，人工核对界面文案 |
| G-02 | 状态变化可见时延（设备侧发生变化 → 总览界面可见） | 轮询周期 3000 ms，最坏约 3 s | P95 ≤ 2.0 s | 性能计时埋点，30 次样本 |
| G-03 | 总览首屏可交互（冷启动） | Console 冷启动 P95 ≤ 2.0 s | P95 ≤ 2.0 s（不退化） | 对照 PC 基线 NFR-01 同口径 |
| G-04 | 异常定位耗时（发现异常 → 确认原因） | 需要跨页翻找，无日志证据 | ≤ 30 s，总览 → 详情 1 次点击 | 5 名用户可用性走查 |
| G-05 | 无效重连次数 | 无抖动分级，短抖动即触发重连 | 短时抖动（<4 s）重连次数下降 ≥ 50% | 断连注入测试对比 |
| G-06 | 24 小时运行资源 | 既有长稳基线通过 | 4 设备轮询下进程内存增长 ≤ 50 MB，0 崩溃 | 24 h 隔离环境长稳 |
| G-07 | PC 摄像头可用性：本机打开摄像头并有画面；安卓/PC 观看端可配对并看到远程 MJPEG 首帧 | 无 PC 摄像头功能 | 本机预览首帧 ≤ 1.5 s；远程观看端首帧 P95 ≤ 2.0 s；权限/占用/拔出/端口冲突 4 类异常 100% 有原因码与下一步 | 3 台摄像头（内置/USB）各 30 次 + 安卓真机/PC 观看端各 20 次 |
| G-08 | PC 摄像头远程接入兼容性 | 无 | 已发布安卓 APK 与现有 Console 零代码改动即可接入；5 路并发内不新增错误请求 | 安卓真机配对/观看/切镜头/变倍/暂停全链路；Console 配对/观看/快照 |

### 1.3 非目标

- 不做产品账号、登录、云同步、云中继、订阅付费；PC 摄像头节点不提供公网穿透、UPnP 端口映射或中继转发。
- 不做远程控制手机（键鼠注入、ADB 调试），不依赖 USB 调试授权。
- 不做 Console 退出或 Windows 睡眠后的云端推送。
- 不新增 Android 端 HTTP 接口（P1 才评估状态推送通道，且必须向后兼容已发布 APK）；**PC 摄像头节点只复用 Android 相机端现有 API 语义的子集，不改动 Android 客户端**。
- 不替代二期 AI 值守（`14-AI增强PRD.md`）与一期 PC Console 的实时观看、事件时间线能力；三期是在其之上增加连接可观测性与 PC 摄像头源。
- 不在 PC 端编辑 Android 端隐私遮罩区域、不做设备端采集参数远程调参。
- PC 摄像头 P0 不采集音频、不做双向对讲/警报/手电（相机端返回 501 `unsupported_on_pc`）；不做 RTSP/HDMI 采集卡/ONVIF/云台 PTZ；不做多路 PC 摄像头同时预览与多镜头热切换（P1）；不做本地事件检测与录像存档（P1）。

### 1.4 术语

| 术语 | 定义 |
| --- | --- |
| 链路探测 | Console 定时向设备发起 `GET /api/status` 并记录成功与否、往返时延 RTT 的行为；本机 PC 摄像头走本机通道，不占远端并发探测名额 |
| 采集心跳（heartbeatAt） | Android `CaptureService` 每 30 秒写入的「值守进程还活着」时间戳；PC 摄像头节点在相机采集运行时同样每 30 秒刷新。与链路是否可达相互独立 |
| 心跳年龄（heartbeatAgeMs） | `status.serverTime - status.heartbeatAt`，两端同源设备时钟，不受 PC 本机时钟偏差影响 |
| 抖动（jitter） | 链路可达但质量下降：RTT 连续超阈值，或码率相对近 60 s 中位数腰斩 |
| 重连退避 | 失败后按指数递增的等待间隔：500 ms 起，×2，封顶 8 s（沿用 `reconnectStore.nextBackoff`） |
| 错过事件摘要 | 重连成功后以 `since=<lastSeenEventAt>` 增量拉取期间新增事件形成的摘要卡片 |
| 原因码 | 形如 `E_*` 或状态细分码的稳定标识，用于日志、通知、诊断包与界面文案对齐 |
| PC 摄像头节点（pc_camera_server） | Console 内置的本机局域网服务：采集本机摄像头编码为 MJPEG，复用 QuietSentry 相机端 HTTP(S) API 子集，经 mDNS 广播并接受安卓/PC 观看端配对与观看 |
| 本机通道 | PC 本机预览/状态采集不经过局域网回环 HTTP，由 Rust 采集模块直接向 UI 推帧与状态；远程观看端才走 HTTPS |
| 观看端 | 安卓 App（已有）或其它 PC Console（已有）等通过 QuietSentry 相机端 API 拉流/控制的客户端 |
| 配对身份指纹（`id` / `fp`） | 设备「配对身份密钥对」（secp256r1，与安卓 `CryptoBox` 同曲线）公钥的 SHA-256 前 8 字节，大写冒号十六进制（如 `7C:1E:5A:90:B2:44`）。`/api/info.id`、mDNS TXT `fp`、mDNS 实例名 `QuietSentry-<去冒号前 6 位>`、配对二维码 `fp` **四处同值**；安卓扫码以此与 `info.id` 强校验。**不是** TLS 证书指纹 |
| TLS 证书指纹（`tlsFingerprint`） | 设备 HTTPS 自签证书公钥的 SHA-256 指纹（与安卓 `TlsIdentity` 同口径）。`/api/info.tlsFingerprint` 返回；客户端按 `host:port` 注册并 pin（端到端口径一致、长度随实现）：PC 节点按 X.509 SPKI 的 SHA-256 全量冒号十六进制输出 |
| 客户端公钥指纹（配对响应的 `fingerprint`） | `POST /api/pair` 成功响应中的 `fingerprint` 是**客户端** `publicKey` 的指纹（安卓 `grantJson` 口径），用于客户端自检与 owner 撤销定位；节点用它作为授权表主键之一 |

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

> 范围说明：以上 Owner/Member/Guest 为 QuietSentry 授权模型的通用语义（安卓端 Guest 只能通过带有效期的邀请 `invite` 加入，TTL 10 分钟–24 小时）。PC 摄像头节点 P0 **只签发 owner 与 member**（首个配对者为 owner，其余为 member，最多 5 个授权，同指纹重配继承原授权不占新名额）；不提供邀请与 Guest（请求含 `invite` → 403 `invalid_invite`），Guest 能力列为 P1 评估项。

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

### 4.1 总体架构（无云端服务端；PC 摄像头节点为本机内置服务）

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
            MON[connection_monitor.rs<br/>2s 探测运行时 / 阈值判定 / 样本环形缓冲]
            CAM[pc_camera.rs<br/>本机摄像头采集 / MJPEG 编码 / 隐私遮罩 / 数字变焦]
            CAMSRV[pc_camera_server.rs<br/>HTTP/HTTPS + mDNS + 配对 + 观看名额 + 控制 API]
            DIAG[console/src/diagnostics.ts + pcMonitor.ts<br/>脱敏诊断包]
            NOTI[notifications.rs + console/src/notifications.ts<br/>本地通知与冷却]
        end
        subgraph React["React + TypeScript UI 与逻辑层"]
            TSMON[monitor/*.ts + pcMonitor.ts<br/>状态机 / 阈值 / NFR 纯逻辑 / 运行时桥接]
            OV[总览 Overview]
            CONN[连接监控 Connection]
            CAMV[PC 摄像头 Camera]
            LOG[日志中心 Logs]
            DRW[设备详情抽屉]
        end
        DB[(SQLite 本地库<br/>设备/事件缓存/24h 降采样样本)]
    end

    subgraph Viewers["局域网观看端（已有，零改动）"]
        APK[安卓 QuietSentry App<br/>DeviceHttp / LiveStreamer / LiveView]
        PCO[其它 PC Console<br/>discovery / real_device / stream]
    end

    CAM --> CAMSRV
    CAMSRV -- "mDNS _quietsentry._tcp + HTTPS 8443-8462" --> APK
    CAMSRV -- "mDNS _quietsentry._tcp + HTTPS 8443-8462" --> PCO
    CAM --> CAMV
    DISC -. mDNS 发现 .-> LD
    DISC -. mDNS 发现 PC 节点 .-> CAMSRV
    Rust -- "HTTPS + 证书 pin + X-Auth-Token" --> DS
    MON --> TRANS --> RDEV
    MON --> RECON
    MON --> DB
    MON --> NOTI
    MON --> React
    React --> TSMON
    React -- Tauri invoke / 事件订阅 --> Rust
    TSMON --> DB
```

**数据流向与「服务端逻辑」说明：**

- QuietSentry 没有中心/云端服务端。**Android 的 `DeviceServer` 与 PC 的 `pc_camera_server` 都是设备侧（相机端）服务端**：负责鉴权（配对令牌）、提供状态/事件/媒体接口。**PC Console 对其他设备仍是纯客户端**，同时在本机启用了 PC 摄像头时额外承载一个仅本机局域网可见的轻量相机节点。
- `pc_camera_server` 默认关闭；只有在用户显式点「启动摄像头节点」后才创建监听端口、mDNS 广播与配对码；停止节点会立即关闭端口、注销 mDNS 并断开远程观看连接（本机预览可继续，关闭摄像头或退出 Console 才释放相机句柄）。
- 现有 Android 观看端（`DeviceHttp` / `LiveStreamer` / `LiveViewActivity` / `DeviceListActivity`）和 PC Console 现有观看链路（`discovery` / `real_device` / `stream`）只依赖 QuietSentry 相机端 API 子集（§5.7），因此接入 PC 摄像头**不需要修改任何观看端代码**。
- 保留现有技术栈：Tauri 2 + React + TypeScript + Rust core + WebView2，不引入 Electron、不引入图表库（Demo 与产品图表均用原生 Canvas 2D 或 SVG 自绘，避免新增依赖与打包体积）。PC 摄像头采集优先在 Rust 侧用 Windows Media Foundation（系统 API，不引入 FFmpeg/GStreamer 重依赖）；JPEG 编码可用极小的纯 Rust 编码器，若引入 crate 须通过安全评审并锁定版本。

### 4.2 组件职责

| 组件 | 位置 | 职责 | 本期改动 |
| --- | --- | --- | --- |
| `DeviceServer` | Android（已有） | 鉴权、状态/事件/媒体/镜头控制接口 | 不改接口（PC 观看端与 PC 相机节点复用其 API 语义） |
| `real_device.rs` | Rust（已有） | 调 `/api/info`、`/api/status`、`/api/events`、`/api/pair` 等 | 复用；状态探测周期由 App 层调度改为 2 s；**补齐 `DeviceStatus` 缺失的 `version`、`lastEventAt`、`camera` 三个字段**（现结构体仅 18 字段，PCM-FR-06「字段全量」与 §6.2 `since` 基准依赖它们）；补 `/api/camera` 读取（P1 PC 端镜头控制 UI 需要）；HTTP 客户端由 `curl --insecure` 改为带真实证书 pin（见 §6.3、附录 B F-13） |
| `connection_monitor.rs` | Rust（已有，T09161） | 运行期 2 s 探测调度、RTT/心跳/工况阈值判定、状态迁移、样本环形缓冲（1800）与日志环形缓冲（5000）；经 Tauri 命令 `connection_monitor_*` 暴露给前端，由 `console/src/monitor/runtime.ts` 通过 IPC 白名单调用 | 已实现；不直接绘制 UI、不承载路由/页面状态 |
| `reconnect.rs` / `reconnectStore.ts` | Rust + TS（已有） | 断连分类与退避策略 | 复用现有 `nextBackoff`，增加「低频恢复探测」阶段；`classifyDisconnect` 按 HTTP 状态区分 401 与 403（§6.1，T09166 回归） |
| `pc_camera.rs` | Rust（已有，T09163） | 枚举/打开本机摄像头、取帧、JPEG 帧缓存、数字变焦裁切、隐私遮罩（整幅涂黑黑帧）、暂停/本机恢复、设备选择，经 Tauri 事件推帧（≤15 fps，本机不回环） | 已实现 P0 单摄像头/变焦/遮罩/暂停；多摄像头切换属 P1 |
| `pc_camera_server.rs` | Rust（已有，T09164） | 本机相机节点本地 HTTP/HTTPS 监听（HTTP 8081–8099 起 / HTTPS 8443–8462 取空闲端口并**持久化**）、自签证书与 TLS 指纹、**配对身份密钥对（secp256r1）与配对身份指纹**、mDNS 广播、`quietsentry://pair` 二维码内容、6 位配对码（失败冷却）与授权表（令牌哈希存储）、观看并发上限 5、兼容 §5.7 的接口与错误码 | 已实现本机节点与配对/控制 API（T09164 端到端测试通过） |
| `console/src/monitor/*` + `pcMonitor.ts` | TS 逻辑层（已有，T09161/T09165/T09168） | `ConnectionProbeTracker` 状态机、退避/阈值/日志/通知/诊断纯逻辑，以及 `localBoundary`/`ipcAllowlist`/`fingerprintFuse`/`frameVault`/`permissionIsolation`/`renderPerf`/`resourceRelease`/`coldStart`/`soakVerifier`；经 `monitor/runtime.ts` 与 `monitor/runtimeBridge.ts` 接入真实链路 | 已实现；UI 只消费该层状态与事件 |
| 总览 / 连接监控 / PC 摄像头 / 日志中心 | React（已有，T09162/T09165） | `App.tsx` 中的四视图状态与侧栏入口 + `pages/ConnectionMonitorPage.tsx` + `pages/PcCameraPage.tsx`（设备详情抽屉、日志中心、诊断导出、系统通知、漏收事件摘要） | 已实现；页面不重复实现阈值/状态机 |
| 诊断包 | TS + Rust 协作（已有，T09167） | `console/src/diagnostics.ts`（500 条日志 + 180 条采样 + 二次脱敏扫描）与 `pcMonitor.ts::buildDiagnosticBundle`（按设备导出 + PC 节点摘要/CAMERA 日志）；Rust 侧不单独维护 `diagnostics.rs` | 已实现；不含画面/令牌/配对码 |
| 本地通知 | Rust + TS 协作（已有，T09167） | `notifications.rs` 负责 Windows Toast 投递与文本转义；`console/src/notifications.ts` 负责开关、免打扰、60 s 冷却与失败降级；`pcMonitor.ts::LocalAlertNotifier` 负责异常触发码与抑制记录 | 已实现；应用未运行不发通知 |

### 4.3 数据同步机制

1. **发现**：mDNS 收 `_quietsentry._tcp`（PC 侧 3 s 超时，超时后保留手动入口）→ 调 `GET /api/info` 读取 `port/tlsPort/tlsFingerprint/model/appVersion/hasOwner`；PC 摄像头节点启动时广播 `name` / `fp` / `https` 三个 TXT 属性（`fp` 为**配对身份指纹**、服务端口为 HTTP 端口、`https` 为 HTTPS 端口），与 Android `LanDiscovery` 完全一致。**自发现过滤**：发现结果中按 `fp == 本机配对身份指纹`（或 host 为本机地址且端口等于节点端口）剔除本机节点——本机 PC 摄像头只以「本机卡片」存在，不进入远端设备添加列表，也不允许与自己配对。
2. **状态采集**：对每台已配对设备，每 2 s 调一次 `GET /api/status`（单设备串行，单请求超时 1500 ms，同一时刻最多 4 台远端设备并发探测），记录 RTT 与会话结果。本机 PC 摄像头由 `pc_camera.rs` 生成同构状态并通过本机通道提供给 `connection_monitor`，不出网、不占远端并发名额。
3. **事件增量**：首次进入时用 `GET /api/events?limit=50`；之后用 `since` 增量或用上一页 `nextCursor` 继续翻页；重连成功后强制走一次 `since=lastSeenEventAt` 补偿；PC 节点 `/api/events` 返回空列表与 `nextCursor=null`（兼容安卓事件侧栏，不做历史事件）。
4. **媒体**：实时画面统一走 `/api/live?quality=main|sub|auto`（MJPEG，边界 `quietsentry-frame`），不纳入本期状态轮询通道，避免视频流与状态探测互相拖累；**`/api/stream/*.mjpeg` 不存在，不得新增调用**（F-03 已于 v1.2 修复 `stream.rs` 与 `streamStore.ts`）。
5. **PC 摄像头**：本机预览由 `pc_camera.rs` 通过 Tauri 事件推帧（限频 ≤ 15 fps）；远程观看端经 `pc_camera_server.rs` 的 HTTPS `/api/live` 拉流；相机控制经 `/api/camera/zoom`、`/api/camera/switch`（P1）、`/api/pause` 到达本机，状态变化写入 `camera` 日志类别并同步到 `pc_device` 卡片。

### 4.4 时序约束

- 状态轮询与 MJPEG 直播使用独立连接；直播的读超时（做断流重连）不与状态探测的超时口径混用。
- 所有阈值、周期、缓冲长度集中定义在 `config` 常量中（见 §5.3 与 §11.4），不在多个模块内各写一份。

---

## 5 接口规范

### 5.1 既有接口复用清单（Android `DeviceServer.kt`）

| 方法 | 路径 | 鉴权 | 用途 | 返回要点 |
| --- | --- | --- | --- | --- |
| GET | `/api/info` | 无 | 发现/设备身份 | `id`（配对指纹）、`name`、`model`、`appVersion`、`port`、`tlsPort`、`tlsFingerprint`、`mode`、`live`、`frameCached`、`hasOwner`、`lastEventAt`、`serverTime` |
| GET | `/api/status` | 令牌 | 链路探测与工况采集 | 21 字段，见 §5.2 |
| GET | `/api/events` | 令牌 | 事件增量/翻页 | `events[]`、`nextCursor`；参数 `limit`（受上限约束）、`type`、`since`、`before`、`deleted=1` |
| GET | `/api/thumbnail` | 令牌 | 事件缩略图 | JPEG；参数 `id` |
| GET | `/api/clip` | 令牌 | 事件片段回放 | `part=main|prev`；并发下载上限 2，超出返回 429 `clip_busy` |
| GET | `/api/snapshot` | 令牌 | 当前帧/最近帧兜底 | JPEG（响应头 `X-Timestamp`）或 404 `no_snapshot`；安卓端遮罩期间仍返回 200（画面已涂黑），**不因遮罩返回 409**；暂停采集时 409 `paused` |
| GET | `/api/live` | 令牌 | MJPEG 直播 | 参数 `quality=main|sub|auto`；`multipart/x-mixed-replace; boundary=quietsentry-frame`（分帧行 `--quietsentry-frame`）；帧头 `X-Timestamp`、`X-Person-Boxes`；观看满 5 路返回 429 `too_many_viewers` |
| GET | `/api/camera` | 令牌 | 镜头与变焦能力 | `running/lens/lenses/canSwitch/zoom/zoomMin/zoomMax/zoomSupported/zoomSteps` |
| POST | `/api/camera/switch` | 令牌 | 切换镜头 | 请求 `{"lens":"front|back|external"}`；错误 `bad_json`(400)、`bad_lens`(400)、`lens_unavailable`(400)、`not_running`(409，相机未采集/正在切换) |
| POST | `/api/camera/zoom` | 令牌 | 数字/光学变焦 | 请求 `{"ratio":2.0}`；**越界（<1.0 或 >4.0）或非法值直接 400 `zoom_out_of_range` / `bad_zoom`，不做静默截断**；相机未采集 409 `not_running`；成功 200 `{"ok":true,"camera":{…}}`（`camera.zoom` 为实际倍率） |
| POST | `/api/pair` | 配对码/公钥/邀请/恢复码 | 配对与授权 | 请求 `{"publicKey":"<Base64(X.509 SPKI)>","code":"<6位>"}`；成功 200 `token`、`role`、`serverPublicKey`（服务端身份公钥 Base64）、`fingerprint`（**客户端**公钥指纹）、`expiresAt`（owner/member 为 0 表示永不过期）；错误 `bad_json`(400)、`missing_public_key`(400)、`missing_code`(403)、`invalid_code`(403)、`invalid_invite`(403，P0 不支持邀请)、`invalid_recovery`(403，P0 不支持恢复码且**不清空授权**)、`limit_reached`(403)、`pair_locked`(403，附 `retryAfterSec`，PC 节点新增冷却) |
| POST | `/api/leave`、`/api/revoke` | 令牌 | 退出/撤销授权 | `/api/leave`：撤销请求者自身令牌；`/api/revoke`（仅 Owner，否则 403 `owner_required`）：请求体 `{"all":true}` 撤销全部、`{"token":"…"}` 按令牌撤销、`{"fingerprint":"…"}` 按客户端公钥指纹撤销；缺目标 400 `missing_target` |
| POST | `/api/pause` | 令牌（Owner 校验） | 暂停采集（P0 无恢复接口） | Member/Guest 返回 403 `owner_required`；相机未开启 409 `not_running`；已暂停再调用幂等 200 `{"ok":true,"paused":true}`；暂停失败 503 `pause_failed`；未确认不得显示成功；恢复必须由相机端本机确认 |
| POST | `/api/siren`、`/api/torch`、`/api/siren/stop`、`/api/torch/stop`、`/api/talk`、`/api/integration/disable` | 令牌 | 既有控制能力 | 本期监控页只展示结果，不新增控制；PC 摄像头节点不支持的接口返回 501 `unsupported_on_pc` |
| GET/POST | `/api/integration` 等 | 令牌/集成凭据 | 第三方只读集成状态 | `integration` 布尔用于判断是否被第三方拉流 |

**鉴权头**：请求头 `X-Auth-Token: <token>`；对播放器类场景兼容 `?token=`（查询参数令牌不得出现在日志里）。错误体统一为 `{"error":"<code>"}`。

**不提供的鉴权通道**：安卓端在集成开启时允许 `/api/live`、`/api/snapshot` 走无令牌 HTTP Basic（`DeviceServer.kt` 集成分支）；PC 摄像头节点**不复制该通道**——不实现 HTTP Basic、不实现 `/api/integration/disable`、不实现 `/console` 网页与 ONVIF/RTSP，`/api/integration` 恒返回 `{"enabled":false}`。PC 节点所有敏感接口（含 `/api/live`、`/api/snapshot`）只认 `X-Auth-Token` 或 `?token=`。

**端点口径提醒（v1.2 已修复）**：流媒体唯一端点为 `/api/live?quality=main|sub|auto`，MJPEG 分帧边界固定为 `quietsentry-frame`（`DeviceServer.kt` 常量 `BOUNDARY`）。仓库中 `console/src-tauri/src/stream.rs::build_mjpeg_endpoint` 曾返回不存在的 `/api/stream/{main|sub}.mjpeg`、`console/src/streamStore.ts` 的 `BOUNDARY` 曾写成 `qs-frame`（缺陷 F-03），v1.2 已统一修复为上述口径并更新两端单测。

### 5.2 `GET /api/status` 响应字段与监控用途（21 字段，与 `DeviceServer.kt` 对齐）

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
| `paused` | boolean | 是否被 Owner 暂停 | 状态「已暂停」，不按离线处理；远程只能暂停，恢复需本机确认 |
| `masked` | boolean | 是否隐私遮罩 | 状态「隐私遮罩」，不按离线处理 |
| `bitrateKbps` | number | 当前码率 | 相对近 60 s 中位数 < 50% 持续 10 s → 波动 WARN |
| `integration` | boolean | 第三方集成是否启用 | 码率低时辅助判断「可能被集成拉流占用」 |
| `camera` | object | 镜头与变焦能力：`running/lens/lenses/canSwitch/zoom/zoomMin/zoomMax/zoomSupported/zoomSteps` | 卡片/详情展示当前镜头与变焦倍率；PC 摄像头节点同样返回该对象，P0 为 `lens=front, lenses=["front"], canSwitch=false, zoomSupported=true, zoomMin=1.0, zoomMax=4.0`，P1 多摄像头时 `canSwitch=true` |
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

#### 5.3.1 PC 摄像头指标口径

| 项 | 口径 |
| --- | --- |
| 主/子码流 | 主码流 640×480 @ 10 fps，子码流 320×240 @ 10 fps；两者都从同一采集帧缩放，不重复打开相机；`quality=auto` 先主码流、写不动降子码流（与 Android 语义一致） |
| 本机预览 | 由 `pc_camera.rs` 直接向 UI 推帧，采集 15 fps、最多每 66 ms 推一帧（≤ 15 fps），不经过 HTTP 回环 |
| 数字变焦 | 软件中心裁切放大，范围 `1.0–4.0`，档位 `zoomSteps=[1,1.5,2,2.5,3,3.5,4]`；**越界（<1.0 或 >4.0）或非数值直接 400 `zoom_out_of_range` / `bad_zoom`，不收敛、不改倍率**（与安卓 `DeviceServer.handleCameraZoom` 同口径）；成功 200 `{"ok":true,"camera":{…}}`；相机未采集（关闭/暂停）409 `not_running`；遮罩期间仍采集，允许变焦 |
| 隐私遮罩 | **整幅遮罩、涂黑不断流**（与安卓 `LanFrameHub` 遮罩=涂黑语义一致）：开启后相机保持采集，本机预览与 `/api/live` 输出帧整幅涂黑，`/api/status masked=true`，`/api/snapshot` 返回 200 黑帧 JPEG + `X-Masked: 1`；**不返回 409、不断流**；仅本机可解除 |
| 节点采集心跳 | 节点运行且相机采集活跃时与 Android 一致每 30 s 刷新 `heartbeatAt`；相机被暂停或关闭后停止刷新（`mode=idle` 时不报采集异常）；遮罩期间仍在采集，心跳照常刷新 |
| 远程观看首帧 | LAN HTTPS 首帧 P95 ≤ 2.0 s；首帧前优先发送缓存帧（`frameCached=true` 时） |
| 观看并发 | `maxViewers=5`，第 6 路返回 429 `too_many_viewers` 与 `maxViewers` 字段；断开连接 1 s 内归还名额 |
| 节点停止 | 停止节点服务 → 端口关闭、mDNS 注销、配对码失效、所有观看连接断开、设备卡进入 `offline`（原因 `E_CAM_NODE_STOPPED`），本机卡片与日志提示「本机节点已停止」 |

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
| `camera_unavailable` | PC 摄像头无权限 / 被占用 / 被拔出 / 无设备 | 摄像头不可用 | 检查 Windows 相机隐私权限、关闭占用程序或重新连接摄像头 |
| `node_stopped` | PC 摄像头节点服务未启动或已停止 | 本机节点已停止 | 在「PC 摄像头」页点击启动节点 |

> 说明：PC 摄像头设备卡沿用同一状态字典；远程观看端满额是观看端侧错误（`E_CAM_VIEWER_LIMIT`），不改变主机状态；本机节点停止时设备卡进入 `offline` 且不触发自动重连（恢复需用户启动节点或重新打开相机）。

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
  category: "DISCOVERY" | "PAIR" | "TLS" | "HEARTBEAT" | "STREAM" | "EVENT" | "AUTH" | "STATE" | "CAMERA";
  code: string;           // 稳定原因码，如 E_RECONNECT_ATTEMPT / E_HEARTBEAT_STALE / E_CAM_VIEWER_JOIN
  message: string;        // 已脱敏，可直接展示
}

// PC 摄像头节点状态（仅 Console 内部，远端状态通过 §5.7 的 /api/info、/api/status 暴露）
interface PcCameraNodeStatus {
  enabled: boolean;                 // 用户是否启用本机摄像头（默认 false）
  nodeRunning: boolean;             // 节点服务是否运行
  cameraOn: boolean;                // 相机采集是否打开
  deviceLabel: string;              // 例如 "集成摄像头（HP TrueVision HD）"
  lens: "front";                    // P0 固定 front；P1 多摄像头映射 front/back
  lenses: ["front"];
  zoom: number; zoomMin: 1; zoomMax: 4; zoomSupported: true;
  paused: boolean;                  // 远程暂停或本机暂停；恢复只能本机确认
  masked: boolean;                  // 隐私遮罩；只有本机能开关
  mirror: boolean;                  // 仅影响本机预览，不影响远程画面
  viewers: Array<{ id: string; name: string; platform: "android" | "pc"; role: "owner" | "member" | "guest"; connectedAt: number; rttMs: number; bitrateKbps: number; lens: string; zoom: number }>;
  watching: number; maxViewers: 5;
  pairCode: string;                 // 6 位数字，仅在主机本机界面/二维码显示；不写日志、不出现在任何 HTTP 响应
  pairCodeExpiresAt: number;        // 生成后 5 分钟过期；一次性使用
  pairFailStreak: number;           // 同一配对码连续失败次数；≥5 进入 30 s 冷却
  pairLockedUntil: number;          // 冷却截止时间（0 表示未冷却），期间 /api/pair 返回 403 pair_locked + retryAfterSec
  httpPort: number; httpsPort: number; // 首次启动取空闲端口后持久化；重启优先复用，不每次重新取首位
  identityFingerprint: string;      // 配对身份指纹：/api/info.id = mDNS TXT fp = 二维码 fp = mDNS 实例名后缀；≠ tlsFingerprint
  tlsFingerprint: string;           // TLS 证书公钥指纹（TlsIdentity 同口径），供客户端按 host:port pin
  mdnsName: string;                 // "QuietSentry-" + identityFingerprint 去冒号前 6 位
  qrPayload: string;                // "quietsentry://pair?host=<ip>&port=<httpPort>&code=<pairCode>&fp=<identityFingerprint>"
  unavailableReason: string | null; // E_CAM_UNAVAILABLE / E_CAM_PERMISSION_DENIED / E_CAM_BUSY / E_CAM_DISCONNECTED
}
```

> 契约均运行在 Console 内部（Rust 采集 → 通过 Tauri 事件推给前端），不改变 Android 任何接口；向后兼容已发布 APK。`PcCameraNodeStatus` 的部分字段（除配对码、令牌外）会按 §5.7 映射为相机端响应。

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
| `E_COND_MASKED` | INFO | `masked=true` | 设备处于隐私遮罩状态，输出画面已整幅涂黑（黑帧），链路探测仍正常。 |
| `E_STORAGE_LOW` | WARN | `storageFreeMb < 1024` | 设备存储将满，旧事件可能被淘汰。 |
| `E_RECOVERED` | INFO | 离线后恢复 | 连接已恢复，本次离线 x 秒，错过 n 条事件。 |
| `E_COND_TIME_LIMIT` | WARN | `stoppedReason=time_limit` | 设备已达到限时并自动停止值守。可在设备端调整或关闭限时设置。 |
| `E_CAM_PERMISSION_DENIED` | ERROR | Windows 相机隐私权限被拒绝 | 无法访问 PC 摄像头（权限被拒绝）。请在「Windows 设置 → 隐私和安全性 → 相机」允许桌面应用访问，然后重试。 |
| `E_CAM_UNAVAILABLE` | ERROR | 无摄像头设备 / 驱动异常 | 未检测到可用的 PC 摄像头。请检查内置摄像头或 USB 连接后重试。 |
| `E_CAM_BUSY` | WARN | 摄像头被其它程序独占 | 摄像头正被其它程序占用。请关闭会议/相机软件后重试。 |
| `E_CAM_DISCONNECTED` | ERROR | 采集过程中摄像头被拔出/失效 | 摄像头连接中断，已停止采集。请重新连接摄像头，Console 会自动重试。 |
| `E_CAM_NODE_STARTED` | INFO | 本机启动节点 | 本机摄像头节点已启动：HTTPS 监听就绪、mDNS 已注册，等待观看端配对。 |
| `E_CAM_NODE_STOPPED` | INFO | 节点服务被本机停止 | 本机摄像头节点已停止，端口与 mDNS 广播已关闭。点击「启动节点」可重新开放远程观看。 |
| `E_CAM_OFF` | INFO | 本机关闭摄像头 | 本机摄像头已关闭，相机句柄已释放，远程观看端无画面；节点服务仍在运行。 |
| `E_CAM_UNMASKED` | INFO | 本机解除隐私遮罩 | 隐私遮罩已在本机解除，恢复采集与画面输出。 |
| `E_CAM_ZOOM` | INFO | 本机/观看端调整数字变焦 | 摄像头变焦倍率已更新并同步到所有观看端。 |
| `E_CAM_PAUSED` | INFO | 远程观看端暂停采集 | PC 摄像头已被远程暂停，恢复需在本机确认。 |
| `E_CAM_RESUMED` | INFO | 本机确认恢复采集 | 摄像头采集已在本机确认恢复。 |
| `E_CAM_MASKED` | INFO | 本机开启隐私遮罩 | 隐私遮罩已开启：相机仍采集，本机与远程输出帧整幅涂黑（黑帧），`/api/live` 不断流、`/api/snapshot` 返回 200 黑帧 + `X-Masked: 1`。 |
| `E_CAM_VIEWER_JOIN` | INFO | 观看端接入成功 | 观看端 x 已接入（平台 / 角色）。 |
| `E_CAM_VIEWER_LEAVE` | INFO | 观看端断开 | 观看端 x 已断开，当前观看 n/5。 |
| `E_CAM_VIEWER_LIMIT` | WARN | 第 6 路观看被拒绝 | 远程观看已满（5/5），新观看端已收到 `too_many_viewers`。 |
| `E_CAM_ZOOM_REJECTED` | WARN | 变焦请求越界或非法被拒 | 远程变焦请求 x 被拒（400 `zoom_out_of_range` / `bad_zoom`），倍率保持不变；越界不收敛，与安卓同口径。 |
| `E_CAM_LENS_SWITCH` | INFO | 镜头切换结果（P1；未采集时 WARN） | 已切换/拒绝切换镜头，原因见接口错误码。 |
| `E_CAM_PAIR_REJECTED` | WARN | 配对请求被拒（`invalid_code`/`missing_code`/`invalid_recovery`/`invalid_invite`/`limit_reached`） | 配对被拒：原因码见消息；既有授权保持不变。 |
| `E_CAM_PAIR_LOCKED` | WARN | 同一配对码连续失败 5 次进入 30 s 冷却 | 配对码多次错误，已冷却 30 秒：期间一律返回 403 `pair_locked` + `retryAfterSec`。 |
| `E_CAM_SNAPSHOT` | INFO | 观看端请求 `/api/snapshot` | 快照请求已处理：200 返回 JPEG + `X-Timestamp`（遮罩期间为黑帧 + `X-Masked: 1`）；暂停 409 `paused`；无帧 404 `no_snapshot`。 |
| `E_CAM_PORT_BUSY` | ERROR | 节点端口段 8080–8099 / 8443–8462 全部占用 | 本机节点无法启动：端口被其它程序占用。请关闭占用程序后重试；本机预览仍可使用。 |
| `E_CAM_FRAME_ERROR` | WARN/ERROR | 连续帧编码/尺寸异常 | 摄像头画面异常，已尝试重建编码器；若持续出现请重新插拔摄像头或重启 Console。 |

**补充登记的正式原因码（v1.1 评审补齐，Demo v1.0 已使用）**：`E_DISCOVERED`（发现设备）、`E_PAIRED`（配对成功）、`E_PROBE_OK`（首次探测成功）、`E_HEARTBEAT_OK`（心跳正常）、`E_LOW_FREQ`（转入低频探测）、`E_MISSED_SYNC`（重连后拉取错过事件）、`E_MANUAL_RETRY`（手动立即重试）、`E_STATE_SYNC`（工况字段同步）、`E_STREAM`（直播流状态）、`E_AUTH_DENIED`（v1.2 新增：业务权限拒绝，如 403 `owner_required`，主状态不变，WARN，文案「该操作仅 Owner 可执行 · 当前角色为 Member，请切换到 Owner 端操作」）、`E_AUTO_DEMO`（仅 Demo 演示控制注入，产品不出现）。`E_CAM_SNAPSHOT` 已由 v1.2 正式登记入表（INFO）。上述代码在日志详情弹窗中均需有对应建议文案，不得只显示裸码。

### 5.7 PC 摄像头节点对外契约（兼容现有观看端，不修改客户端）

**设计原则**：PC 摄像头节点是「一台 QuietSentry 兼容相机」，不是新协议。安卓 `DeviceHttp` / `LiveStreamer` / `LiveViewActivity` / `DeviceListActivity` 与 PC Console `discovery` / `real_device` / `stream` 已经约定了相机端行为，节点按下列契约实现即可被两端直接接入。

#### 5.7.1 传输、发现与配对

| 项 | 约定 |
| --- | --- |
| 端口 | 复用 Android 相机端端口段：HTTP `8080–8099`、HTTPS `8443–8462`；**按安卓 `DeviceServer` 同口径从 8081 起按序取第一个空闲端口，并持久化所选 `(httpPort, httpsPort)`**。重启节点或 Console 时优先复用上次端口；仅当原端口被占用时才顺延到下一个空闲端口，并在 UI 明确提示「端口已变更，已配对观看端需重新核对指纹/配对」；全占用报 `E_CAM_PORT_BUSY`，不得每次启动重新取首位、不得随机跳到未知端口段 |
| 监听范围 | 仅本机局域网接口；不启用 UPnP/NAT-PMP，不提供公网转发；首次启动由 Windows 防火墙提示放行，用户拒绝时 UI 明确提示「远程观看不可用」 |
| TLS 证书 | 本机生成自签 ECDSA P-256 证书（CN=设备名）并**持久化证书与私钥**（更换会使所有观看端 pin 失效）；`tlsFingerprint` = 证书公钥的 SHA-256 冒号十六进制（与 Android `TlsIdentity` 同口径，`/api/info.tlsFingerprint` 返回）；`/api/info.tlsPort` 与 `tlsFingerprint` 必填。**pin 是客户端行为**：节点无法知道客户端是否 pin，节点侧只保证「未配对连接仅可访问 `/api/info`（仅 HTTP 端口）与 `/api/pair`（仅 HTTPS 端口），其余接口一律要求有效令牌」；HTTP 端口上访问除 `/api/info` 以外的接口返回 403 `{"error":"https_required"}` |
| 配对身份（身份指纹） | 节点生成并持久化 **secp256r1 密钥对**（与 `CryptoBox` 同曲线）；身份公钥 = Base64(X.509 SubjectPublicKeyInfo，无换行)；**配对身份指纹 = SHA-256(身份公钥 DER) 前 8 字节，大写冒号十六进制**（如 `7C:1E:5A:90:B2:44`）。`/api/info.id`、mDNS TXT `fp`、mDNS 实例名 `QuietSentry-<指纹去冒号前 6 位>`、二维码 `fp`、`/api/pair` 响应的 `serverPublicKey` 所指公钥——四处同源；**它不是 TLS 证书指纹，二者不可混用**（安卓扫码以 `payload.fp == info.id` 强校验，填错即配对失败） |
| mDNS | 服务类型 `_quietsentry._tcp`；实例名 `QuietSentry-<配对身份指纹去冒号前 6 位>`；端口=HTTP 端口；TXT：`name=<设备名>`、`fp=<配对身份指纹>`、`https=<HTTPS 端口>`（与 `LanDiscovery.kt`、`discovery.rs` 完全一致）；发现结果须剔除本机节点（§4.3） |
| 配对码 | 6 位数字，仅本机「PC 摄像头」页与二维码显示，5 分钟过期、一次性使用（配对成功或刷新即失效）；不写日志、不出现在 `/api/info`、`/api/status` 或诊断包中。**冷却**：同一配对码连续失败 5 次 → 30 s 冷却，期间 `/api/pair` 一律 403 `pair_locked` 并附 `retryAfterSec`，写 `E_CAM_PAIR_LOCKED`；冷却结束后仍用原码（未过期时） |
| 配对处理 | `POST /api/pair` 仅 HTTPS 端口受理，请求 `{"publicKey":"<Base64(X.509 SPKI)>","code":"<6位>"}`；与安卓 `DeviceServer.handlePair` 同口径：JSON 非法/缺字段 → 400 `bad_json`、缺 `publicKey` → 400 `missing_public_key`、缺 `code` → 403 `missing_code`、码错/过期 → 403 `invalid_code`、满额 → 403 `limit_reached`；首个配对者为 `owner`，之后为 `member`，最多 5 个授权；**同一客户端公钥指纹重配继承原授权（角色不变）不占新名额**；成功 200 `{"token","role","fingerprint","serverPublicKey","expiresAt":0}`，其中 `fingerprint` 是**客户端公钥指纹**、`serverPublicKey` 是节点身份公钥 Base64、`expiresAt=0` 表示 owner/member 令牌永不过期。本机操作员始终拥有最高权限（可本机恢复/停止节点），不因远程成为 Owner 而丢失 |
| 恢复码 / 邀请 / Guest | P0 **不提供**恢复码接管与邀请：请求体含 `recoveryCode` → 403 `{"error":"invalid_recovery"}`，且**不得清空任何既有授权**（安卓端在首次配对失败后会自动携带 `recoveryCode=<同一配对码>` 重试一次，节点必须显式返回该错误而非 400 `bad_json`，更不能照搬安卓「命中恢复码即 revokeAll」）；含 `invite` → 403 `invalid_invite`；不签发 Guest，P1 再评估。被拒请求写 `E_CAM_PAIR_REJECTED` |
| 扫码二维码 | 本机「PC 摄像头」页展示 `quietsentry://pair?host=<本机局域网 IPv4>&port=<httpPort>&code=<6位>&fp=<配对身份指纹>` 二维码（与 `PairingQr.kt` 四参数同格式，缺一不可；二维码由前端 Canvas/JS 自绘或 Rust 轻量实现，不新增运行时依赖）。安卓端扫码后先按 `port` 调 `/api/info` 校验 `info.id == fp`，再按 `info.tlsPort` 注册 TLS pin 并 `POST /api/pair`；PC Console 端 P0 不要求扫码 |
| 令牌 | 128 位随机数（Base64URL 无填充，与 `CryptoBox.randomToken(16)` 同量级）；本机授权表只存 `tokenHash = SHA-256(token)` 与 `role / 客户端公钥指纹 / 创建时间 / expiresAt`。鉴权时对来令牌求哈希后**常量时间比对**；`/api/leave` 以请求携带令牌的哈希定位并撤销自身；`/api/revoke` 仅 Owner（否则 403 `owner_required`）：`{"all":true}` 撤销全部、`{"token":"…"}` 按令牌哈希撤销、`{"fingerprint":"…"}` 按客户端公钥指纹撤销，缺目标 400 `missing_target`。**授权表主键 = 客户端公钥指纹，不按 `host:port` 索引**；本机界面可「全部断开」一键清空授权 |
| 证书/配对码泄露防护 | 见上「配对码」与 §6.3、§11.2；诊断包脱敏不含配对码与令牌 |

#### 5.7.2 接口兼容矩阵

| 接口 | PC 摄像头节点 P0 行为 | 安卓观看端兼容性 | PC Console 观看端兼容性 |
| --- | --- | --- | --- |
| `GET /api/info` | 返回 `id=配对身份指纹`、`name`、`model="PC Camera"`、`appVersion`、`port`（HTTP 端口）、`tlsPort`、`tlsFingerprint`（TLS 证书指纹，**非** `id`）、`mode`、`live`、`frameCached`、`hasOwner`、`lastEventAt`、`serverTime`；HTTP/HTTPS 均可访问 | 直接可用（mDNS 发现、扫码 `fp==id` 校验、手动配对） | 直接可用（`fetch_info` 校验指纹后配对） |
| `GET /api/status` | 返回 §5.2 全部 21 字段；桌面映射：`battery=100`、`charging=true`、`thermal=0`、`storageFreeMb=系统盘剩余`、`maxViewers=5`、`grants=有效授权数`、`integration=false`、`mode=camera 运行时 guard，否则 idle`、`stoppedReason=none`、`camera` 按 §5.2 生成（P0：`lens=front, lenses=["front"], canSwitch=false, zoomSupported=true, zoomMin=1.0, zoomMax=4.0, zoomSteps=[1,1.5,2,2.5,3,3.5,4]`） | 直接可用 | `real_device.rs` 需补齐 `version`/`lastEventAt`/`camera` 字段后全量可用（§4.2） |
| `GET /api/live?quality=` | 仅 HTTPS + 令牌；Content-Type `multipart/x-mixed-replace; boundary=quietsentry-frame`，分帧行 `--quietsentry-frame`；首帧前若缓存存在先发缓存帧；每帧 `X-Timestamp`；`X-Person-Boxes` 可省略或空串；满 5 路 429 `too_many_viewers`（附 `maxViewers`）。**暂停**：新连接 409 `paused`，已建立连接以 EOF 结束；**遮罩**：不断流，继续输出整幅黑帧（每帧带 `X-Masked: 1`） | `LiveStreamer` / `MjpegClient` 直接可用；暂停/遮罩分别按 `paused`/`masked` 状态展示 | `stream.rs` 直接可用 |
| `GET /api/snapshot` | 仅 HTTPS + 令牌；JPEG + `X-Timestamp`；无帧 404 `no_snapshot`；暂停 409 `paused`；**遮罩不返回 409**：返回 200 整幅黑帧 JPEG 并附 `X-Masked: 1`（与安卓「遮罩=涂黑、快照永不因遮罩 409」一致） | 观看端快照兜底可用 | `real_device.rs` 快照可用 |
| `GET /api/events` | 200 `{"events":[],"nextCursor":null}`（不提供历史事件；P1 再扩展本地事件） | `DeviceListActivity` 事件侧栏不报错，显示空 | `real_device.rs` 事件拉取成功但为空 |
| `GET /api/camera` | `running/lens="front"/lenses=["front"]/canSwitch=false/zoom/zoomMin=1.0/zoomMax=4.0/zoomSupported=true/zoomSteps=[1,1.5,2,2.5,3,3.5,4]` | `LiveViewActivity` 隐藏镜头切换、显示变倍控件 | P1 读取能力 |
| `POST /api/camera/switch` | 仅 HTTPS + 令牌；非法 JSON/缺字段 400 `bad_json`；相机未开启或已暂停 409 `not_running`；P0 单摄像头 400 `lens_unavailable`；P1 多摄像头：切换枚举顺序（`front`/`back`）并异步重开 | 按钮在单摄像头下隐藏，调用也不会破坏状态 | P1 |
| `POST /api/camera/zoom` | 仅 HTTPS + 令牌；`ratio` 非数值或 ≤0 → 400 `bad_zoom`；**超出 [1.0,4.0] → 400 `zoom_out_of_range`，不收敛、不改倍率**（与安卓 `DeviceServer.handleCameraZoom` 一致）；相机未开启或已暂停 → 409 `not_running`；遮罩期间仍采集，允许变焦；成功 200 `{"ok":true,"camera":{…}}` | 直接可用（`DeviceHttp.zoom` 读 `error` 字段判定失败） | P1 |
| `POST /api/pair` / `leave` / `revoke` | 仅 HTTPS 受理 `/api/pair`（HTTP 端口 403 `https_required`）；按 §5.7.1 与 §5.1 错误码实现；`recoveryCode` → 403 `invalid_recovery` 且不清空授权；`invite` → 403 `invalid_invite`；冷却期 403 `pair_locked` + `retryAfterSec`；`/api/revoke` 仅 Owner | `DeviceHttp.pair/leave` 可用（失败自动带 `recoveryCode` 重试一次会稳定得到 `invalid_recovery`，不影响既有授权） | `real_device_pair` 可用 |
| `POST /api/pause` | 仅 Owner 可调用（Member/Guest 403 `owner_required`）；相机未开启 409 `not_running`；已暂停再调用幂等 200 `{"ok":true,"paused":true}`；暂停失败 503 `pause_failed`；暂停采集并保持节点监听；**不提供远程恢复接口** | `LiveViewActivity` 暂停可用，恢复需回 PC 本机 | 同左 |
| `/api/siren`、`/api/torch`、`/api/talk` 及 stop | 501 `{"error":"unsupported_on_pc"}`；不落任何本机声音/灯光动作 | 点击后显示失败 Toast，不崩溃 | 不调用 |
| `/api/thumbnail`、`/api/clip` | 404 `{"error":"not_found"}`（P1 有本地事件后再实现） | 不使用 | 不使用 |
| `/api/integration` | 200 `{"enabled":false}`；只读；不实现 `/api/integration/disable`、不实现 HTTP Basic 通道、不实现 `/console` 页面与 ONVIF | 不使用 | 不使用 |

#### 5.7.3 远程控制与隐私边界（P0）

- **可远程执行**：观看、快照、切换镜头（P1）、数字变焦（1.0–4.0，越界拒绝不收敛）、暂停采集（Owner）、断开自身授权。
- **仅本机可执行**：恢复采集、解除隐私遮罩、开启/停止节点服务、开关摄像头、刷新配对码、撤销全部授权、选择主摄像头、镜像预览。
- **隐私遮罩语义（与安卓 `LanFrameHub` 对齐：遮罩 = 整幅涂黑，不是断流）**：开启后相机保持采集，但本机预览与 `/api/live` 的所有输出帧在编码前整幅涂黑；`/api/status masked=true`；`/api/snapshot` 返回 200 整幅黑帧 JPEG + `X-Masked: 1`；`/api/live` 不断流、继续输出黑帧（每帧 `X-Masked: 1`）；**不返回 409、不 EOF**，观看端据 `masked=true` 展示「隐私遮罩中」而非进入错误重连；PC 本机 UI 与任务栏托盘图标必须显示「隐私遮罩中」。解除仅可在本机。
- **远程暂停语义**：`paused=true` 后停止采集并保留监听；新 `/api/live` 返回 409 `paused`，已建立流以 EOF 结束，`/api/snapshot` 返回 409 `paused`，`/api/camera/zoom|switch` 返回 409 `not_running`；`/api/status` 持续返回 `paused=true`，观看端显示「已暂停」而非离线并按自身退避重连；本机 UI 顶部展示黄色横幅「已被远程观看端暂停 · 点击本机确认恢复」，仅点击本机按钮才恢复采集并记 `E_CAM_RESUMED`。
- **状态回写**：任何远程控制都要写 `CAMERA` 类别日志（含操作类型、角色、来源 IP 脱敏后仅末段、结果），并同步到设备卡与时间线。

---

## 6 异常处理机制

### 6.1 断连分类与重连策略

复用一期 `reconnectStore.classifyDisconnect` 的五类分类，并映射到本期动作：

| 分类 | 判定关键字/来源 | 自动重试 | 退避 | 界面行为 |
| --- | --- | --- | --- | --- |
| `network` | 连接拒绝、网络不可达、RST 等 | 是 | 500 ms × 2^min(n,4)，封顶 8 s；10 次后转 30 s 低频探测 | `reconnecting`，显示第 n 次与下次重试倒计时 |
| `timeout` | 读超时 / 1500 ms 探测超时 | 是 | 同上 | 同上 |
| `protocol` | MJPEG 分帧异常、`Content-Type` 异常 | 是 | 同上；先断开旧媒体连接再重建 | 卡片标「连接异常」，详情给恢复步骤 |
| `auth_expired` | **仅 HTTP 401** / `unauthorized`（令牌失效或被撤销） | 否 | — | `auth_expired`，不自动重连，引导重新配对 |

**403/409/429 不是连通性问题，不得归入 `auth_expired`（v1.2 修订；现 `classifyDisconnect` 把 403/forbidden 也归 `auth_expired`，实施时须按 HTTP 状态码区分）**：

| 响应 | 归类与处理 |
| --- | --- |
| 401 `unauthorized` | `auth_expired`：停止自动重连，引导重新配对 |
| 403 `owner_required` | 权限拒绝：主状态保持原样（通常 `online`），写 WARN 日志（类别 `AUTH`，原因码沿用 `E_AUTH_DENIED`），提示「仅 Owner 可执行」；不重连、不改主状态 |
| 403 `limit_reached` / `invalid_invite` / `invalid_recovery` / `invalid_code` / `missing_code` / `pair_locked` | 仅出现在配对流程：保持未配对状态，按 error 码给文案（`pair_locked` 展示 `retryAfterSec` 倒计时），不进入重连退避 |
| 409 `not_running` / `paused` | 设备未在采集或已暂停（非链路故障）：按 `/api/status` 工况展示，操作提示原因，不改主状态 |
| 429 `too_many_viewers` / `clip_busy` | 仅影响媒体/片段操作：状态探测不受影响，播放器/片段区展示「并发已满」并给重试 |
| `tls` | 证书校验失败、握手失败、指纹不一致 | 否 | — | `insecure` 或 `error`，要求核对指纹后手动处理 |

**去抖原则**：短于 4 s 的瞬断（1 次 miss 后即恢复）只记 WARN 日志与卡片「波动」角标，不计入离线、不弹通知、不触发「错过事件」摘要超过实际新增的事件数。

### 6.2 数据丢失补偿

1. 重连成功（`online`）后，若离线期间 missed 探测次数 ≥ 2，向设备发起 `GET /api/events?since=<lastSeenEventAt>&limit=50`。
2. 若响应含 `nextCursor`，继续以 `before=nextCursor` 翻页直到无游标；拉取上限 500 条，超出只计数不落库。
3. 生成「错过事件」摘要卡：错过条数、时间范围、最近 3 条事件标题/时间/类型；点击跳转事件中心。
4. **边界**：不补发离线期间的 Windows 通知，不补回错过的视频（遵循 PC 基线「PC 断线期间不补回错过的视频」）；PC 摄像头节点 `/api/events` 返回空列表时视为「无新增事件」，不生成 0 条摘要卡。
5. 若拉取返回 401，转 `auth_expired`，不展示摘要。

### 6.3 安全校验

- **传输与证书 pin（现状与本期要求）**：已配对设备只允许通过 HTTPS（8443–8462）并完成**真实证书 pin** 后才发送令牌；HTTP-only 设备进入 `insecure`，**不得发送令牌**（E_INSECURE_HTTP）。**现状核实**：`real_device.rs` 的全部请求（`info`/`status`/`events`/`pair`/`live`）走 `curl --insecure`，`cert_pin.rs` 只对前端传入的 expected/observed 字符串做比对（`certificateStore.ts`），并不校验证书本身，令牌会在未校验证书的连接上发出。**本期要求**：发送任何令牌前先完成证书校验——`curl --pinnedpubkey sha256//<base64>` 或改用 Rust TLS（rustls/native-tls）校验证书并比对 `tlsFingerprint`——校验失败或指纹变化即中止且**不发送令牌**；此为 PCM-FR-01~10 的实施前置修复项（附录 B F-13）。
- **指纹变化**：已 pin 的指纹与设备当前返回不一致 → `E_FINGERPRINT_MISMATCH`，立即停止自动重连，要求用户人工核对设备屏幕上的指纹。
- **令牌**：令牌只存 Windows Credential Manager / DPAPI（沿用一期），不写 SQLite、不写 localStorage、不写日志；`?token=` 查询形式仅用于播放器，Console 自身所有探测请求一律走 `X-Auth-Token` 头。
- **日志与诊断包脱敏**：导出前用正则扫描 `token`、`Bearer`、`Authorization`、`X-Auth-Token`、6 位配对码字段，命中即替换为 `***` 并在诊断包头部记录「已脱敏」。
- **权限**：暂停接口的 Owner 校验由设备端负责，Console 不把「Member 可以看到暂停按钮」等同于可执行；Member/Guest 的监控视图只读。
- **最小化**：监控数值样本与日志只在本机保存，不上传任何服务器；监控指标不采集画面内容；PC 摄像头画面仅在本机内存与局域网内已配对观看端之间传输，不落盘、不上传（见 §5.7.3）。
- **PC 摄像头节点默认关闭**：不首次启动即监听；必须用户在本机显式开启，并展示当前监听地址、端口与配对码；一键停止即关闭端口与 mDNS 广播。
- **PC 摄像头传输**：远程观看强制 HTTPS；节点侧**不做客户端 pin 判定**（pin 是客户端行为），只保证：HTTP 端口仅用于 mDNS 发现与 `/api/info`，其余接口（含 `/api/pair`、`/api/status`、`/api/live`、`/api/snapshot`）在 HTTP 端口一律 403 `https_required`；HTTPS 端口上除 `/api/info`、`/api/pair` 外均要求有效令牌（`X-Auth-Token` 或 `?token=`），不实现 HTTP Basic 集成通道。客户端（安卓 `TlsTrust` + `TlsIdentity`、Console 经上条真实 pin）按 `tlsFingerprint` 完成 pin。
- **PC 摄像头权限**：远程不可开启相机、不可解除暂停/遮罩、不可启动节点；配对码 5 分钟过期且一次性、同一码连续失败 5 次冷却 30 s（403 `pair_locked` + `retryAfterSec`）；`recoveryCode` 一律 403 `invalid_recovery` 且不清空授权；`invite` 一律 403 `invalid_invite`；连续观看满 5 路后拒绝新连接。
- **PC 摄像头数据**：P0 不落盘任何摄像头画面（快照仅内存回传）；诊断包只含节点状态与日志，不含帧数据；日志不写配对码、令牌、`?token=` 查询串与原始画面。

### 6.4 睡眠唤醒与多实例

- Windows 从睡眠恢复后：在 1 s 内对全部已配对设备触发一次立即探测，并写一条 `INFO` 日志「系统唤醒，重新探测 N 台设备」；若期间离线，按 §6.2 走补偿，摘要注记「睡眠期间可能错过事件」。
- 同一设备存在多个窗口视图时，由 Rust `connection_monitor` 单实例持有调度，前端只订阅事件，避免重复轮询放大设备压力。
- Windows 从睡眠恢复后，`pc_camera.rs` 需要重新枚举并打开摄像头（系统睡眠会释放或挂起相机句柄）；重新打开失败时展示对应 `E_CAM_*` 原因并允许用户点「重新检测摄像头」，不做无限热循环重试。若节点已启用，恢复后重新注册 mDNS 与监听端口，并让远程观看端按既有重连策略自动恢复。

### 6.5 设备端特殊工况的统一口径

`paused`、`masked` 优先于「离线」：只要状态接口可达且字段为真，主状态就是 `已暂停`/`隐私遮罩`，不判离线、不弹离线告警；`throttled`、`stoppedReason`、`heartbeatAgeMs` 作为工况展示在卡片副文案与详情中。

### 6.6 PC 摄像头异常处理

| 异常 | 检测方式 | 界面与状态 | 自动恢复 | 日志 / 通知 |
| --- | --- | --- | --- | --- |
| Windows 相机权限被拒 | 系统打开相机返回拒绝 | 预览区显示原因与「打开 Windows 相机设置」指引；设备卡工况 `camera_unavailable` | 用户改权限后点重试/重新打开 | `E_CAM_PERMISSION_DENIED` + 通知（ERROR） |
| 无摄像头设备 | 枚举结果为空 | 预览区空态「未检测到摄像头」；允许刷新 | 监听 USB 热插拔事件或每 5 s 轻量枚举（仅在本页可见时） | `E_CAM_UNAVAILABLE`（WARN） |
| 摄像头被其它程序占用 | 打开失败（占用/独占） | 预览区「摄像头被占用，请关闭其它相机应用」 | 用户关闭占用程序后点重试；本页可见时每 3 s 重试一次，最多 3 次 | `E_CAM_BUSY`（WARN） |
| 采集过程中被拔出 | 取帧连续失败/设备丢失 | 停止推流，设备卡进入 `offline`（原因 `E_CAM_DISCONNECTED`）；远程观看端收到流 EOF 后按自身退避重连 | 重新插入后自动重新打开并回 `online` | `E_CAM_DISCONNECTED` + 通知 |
| 节点端口全部占用 | 启动绑定失败 | 节点保持关闭，提示端口范围占用；本机摄像头仍可本地预览 | 用户释放端口后点启动 | `E_CAM_PORT_BUSY`（ERROR） |
| 节点原端口被占用 | 启动绑定失败（持久化端口被占） | 顺延到下一个空闲端口并提示「端口已变更：已配对观看端需重新核对指纹/配对」 | 用户释放原端口后下次启动可复用原端口 | 首次提示即可，不刷屏 |
| 配对码连续失败 | 同一配对码失败累计 5 次 | 本机页显示「已冷却 30 秒」倒计时；期间 `/api/pair` 一律 403 `pair_locked` + `retryAfterSec` | 冷却结束自动恢复（仍用原码，未过期时） | `E_CAM_PAIR_LOCKED`（WARN） |
| 防火墙拒绝入站 | 本地监听成功但远程不可达 | 节点状态显示「已启动，但 Windows 防火墙可能拦截」；给放行指引 | 用户放行后立即恢复 | 不刷屏，仅首次提示 |
| 观看并发已满 | 第 6 路 `/api/live` | 新观看端收到 429 `too_many_viewers`；主机端日志与观看列表标明满额 | 任一路断开后 1 s 内释放名额 | `E_CAM_VIEWER_LIMIT`（WARN） |
| 遮罩/暂停期间请求画面 | `/api/snapshot`、`/api/live` | **暂停**：`/api/snapshot` 409 `paused`、新 `/api/live` 409 `paused`、已建立流以 EOF 结束；**遮罩**：`/api/snapshot` 200 黑帧 + `X-Masked: 1`、`/api/live` 输出黑帧不断流；两者 `masked`/`paused` 字段同步，观看端按状态解释 | 仅本机解除/恢复后输出真实画面 | `E_CAM_MASKED` / `E_CAM_PAUSED` |
| 视频帧损坏/编码失败 | 连续 3 帧编码失败或尺寸异常 | 丢弃坏帧并重建编码器；连续 10 次失败按「摄像头不可用」处理 | 重建成功回正常；否则等用户重试 | `E_CAM_FRAME_ERROR`（WARN/ERROR） |
| 本机节点停止 | 用户点击停止 | 设备卡 `offline`、原因 `E_CAM_NODE_STOPPED`；不自动重连、不弹离线告警 | 用户重新启动节点 | `E_CAM_NODE_STOPPED`（INFO） |

---

## 7 功能需求列表

### 7.1 P0 需求（本期交付范围）

| 编号 | 名称 | 需求说明与规则 | 验收标准 |
| --- | --- | --- | --- |
| PCM-FR-01 | 连接总览仪表盘（P0） | 顶栏全局状态胶囊（在线 x/y 或无设备/全部离线）；4 张 KPI 卡：① 在线设备（x/y）② 平均延迟 P50（ms，无在线设备显示「—」）③ 探测成功率（**近 60 个探测周期内全部设备探测点的成功数 / 总点数**，每周期每台设备 1 点，5 台设备最多 300 点；无样本显示「—」；副文案「最近 N 个探测点汇总」与 Demo 一致）④ 最近 24 h 事件数（取本地事件缓存）；每卡带 60 s 迷你曲线与状态副文案；首屏默认展开设备卡片网格 | 首屏 2 s 内可交互；KPI 数值与设备卡一致；无设备时展示空态与添加入口 |
| PCM-FR-02 | 设备连接状态卡片与指示器（P0） | 每台设备一张卡：名称/型号/角色、状态胶囊（色 + 图标 + 文字，不单靠颜色）、延迟 RTT、码率、电量、温度、最近心跳年龄、最近 60 次探测小方块条（成功 `--ok`、失败 `--danger`、无数据 `--line`）、波动/工况角标；点击卡片打开详情抽屉；卡片内提供「立即重试」图标按钮 | 各状态视觉与 5.4 字典一致；状态切换有 220 ms 过渡；「立即重试」在 100 ms 内给出按下态并在完成后更新卡片 |
| PCM-FR-03 | 实时链路曲线（P0） | 1 s 刷新；指标切换「延迟 ms / 码率 kbps / 心跳年龄 s」；时间窗 60 s（默认）/ 5 min / 15 min；阈值色带：延迟 150 ms 起 `--warn`、400 ms 起 `--danger`；显示当前值、P50、最大值；无数据时画基线网格与「等待样本」文案 | 60 s 窗口保留 30 点以上；切换指标/窗口 ≤ 100 ms 完成重绘；曲线不越出容器，高 DPI 屏幕不模糊 |
| PCM-FR-04 | 连接状态机与重连可视化（P0） | 横向状态条：`发现 → 配对 → 连接中 → 在线` 主干，旁支展示 `波动 / 重连中 / 离线` 与 `已暂停 / 隐私遮罩 / 授权过期`；高亮当前状态，已完成节点实色；右侧「最近状态迁移时间线」列出最近 10 条（时间、从→到、原因码、耗时）；重连中显示「第 n 次重试 · 下次 x 秒后」与进度环，附「立即重试」按钮 | 状态迁移与后端日志逐条一致；倒计时每秒更新；退避序列与 6.1 完全一致 |
| PCM-FR-05 | 实时日志中心（P0） | 级别筛选（全部/INFO/WARN/ERROR）、设备筛选、类别筛选（发现/配对/TLS/心跳/流/事件/鉴权/状态/摄像头 CAMERA，与 PCM-FR-22 一致）、关键词搜索；自动滚动可暂停/恢复；单条点击展开详情（原因码、设备、时间、完整消息、建议）；支持复制单条与「复制当前筛选结果」（最多 500 条）；新日志滑入高亮 1.5 s | 5000 条日志下筛选 ≤ 200 ms、滚动流畅；空结果显示空态；导出/复制内容已脱敏 |
| PCM-FR-06 | 设备详情抽屉（P0） | 右侧抽屉 480 px：连接信息（主机、HTTP 端口、TLS 端口、证书指纹前 12 位、角色、发现方式 mDNS/手动、安全模式 HTTPS + pin）、`/api/status` 全量字段的中文解释、当前工况、最近事件 3 条、连接与状态迁移时间线；离线时标注「数据截至 HH:mm:ss」 | 点击卡片 1 次可达；Esc 关闭并把焦点还给来源卡片；打开时焦点落入抽屉 |
| PCM-FR-07 | 本地异常通知（P0） | 触发条件：离线 ≥ 15 s、`auth_expired`、`E_FINGERPRINT_MISMATCH`、`stoppedReason` 为 `heat_stop`/`low_battery_stop`、`heartbeatAgeMs > 180 s`；同一设备同一原因码 60 s 冷却去重；仅应用运行期间发送 Windows 本地通知，同时托盘图标显示异常徽标；通知点击打开对应设备详情 | 100 次故障注入中通知与冷却命中正确；通知内容不含敏感字段；应用未运行时无通知 |
| PCM-FR-08 | 重连后错过事件摘要（P0） | 按 §6.2 拉取并生成摘要卡（错过条数、时间范围、最近 3 条）；显示在总览顶部与设备详情；点击跳转事件中心对应筛选 | 构造离线 2 分钟并产生 3 条事件，恢复后摘要显示 3 条；无新增事件时不显示摘要卡 |
| PCM-FR-09 | 诊断包导出（P0） | 导出当前设备的：版本信息、连接信息（不含令牌/配对码）、最近 500 条日志、最近 180 个探测样本（6 分钟）、24 h 降采样摘要；格式 Markdown + 同名 JSON；生成前做脱敏扫描 | 对导出文件做敏感词扫描 0 命中；导出 500 条日志 ≤ 500 ms；文件名含设备名与时间戳 |
| PCM-FR-10 | 多设备总览与容量显示（P0） | 最多管理 5 台设备（含本机 PC 摄像头，启用 PC 摄像头时占用 1 个名额）、最多 4 路远端实时同屏（沿用一期口径）；设备超过 5 台时总览显示「已达设备上限」并禁用添加；远端同时探测上限 4 台，第 5 台远端设备排队并在设备卡标注「排队中」；本机 PC 摄像头走本机通道，不占远端并发探测名额 | 添加第 6 台收到明确拒绝；并发探测不超过 4；容量口径与 PRD-QuietSentry-PC.md §3.4 一致 |

### 7.2 PC 摄像头（v1.1 新增，P0 交付范围）

| 编号 | 名称 | 需求说明与规则 | 验收标准 |
| --- | --- | --- | --- |
| PCM-FR-18 | PC 本机摄像头采集与实时预览（P0） | 在「PC 摄像头」页一键启用/关闭本机摄像头（内置或 USB UVC）；Rust `pc_camera.rs` 枚举、打开、取帧并编码 JPEG，本机预览 ≤ 15 fps 并经 Tauri 事件推给 UI；显示当前设备名、分辨率、实际帧率、码率、供电方式；提供本机暂停/恢复、隐私遮罩、镜像预览（仅本机）；无权限/无设备/被占用/被拔出分别给出 `E_CAM_*` 原因与下一步；P0 单摄像头（`lens=front`），支持 1.0–4.0 数字变焦；**隐私遮罩 = 整幅涂黑但继续采集输出黑帧**（`/api/live` 不断流、`/api/snapshot` 200 黑帧 + `X-Masked: 1`）；采集期间 Windows 相机指示灯应正常点亮 | 授权后首帧 ≤ 1.5 s；CPU 增量 ≤ 8%（4 核，640×480@10）；连续运行 2 h 0 崩溃、无句柄泄漏；拒绝权限时 100% 显示明确指引；关闭/退出 Console 时释放相机句柄；P0 不采集音频 |
| PCM-FR-19 | PC 摄像头节点服务与配对（P0） | 「PC 摄像头」页可启动/停止本机节点服务（默认关闭，必须本机显式开启）；节点复用端口段（HTTP 从 8081 起 / HTTPS 8443–8462 取空闲端口并**持久化**，重启优先复用，被占用才顺延并提示）；持久化 **secp256r1 配对身份密钥对**与 TLS 证书；生成并展示**配对身份指纹**（`id`/`fp`/实例名/二维码 `fp` 同源）与 **TLS 证书指纹**（`tlsFingerprint`，二者分开展示不得混称）；注册 mDNS `_quietsentry._tcp`（TXT `name/fp/https`）；展示接入地址、`quietsentry://pair` 二维码与 6 位配对码（5 分钟过期、一次性、同一码连续失败 5 次冷却 30 s → 403 `pair_locked` + `retryAfterSec`）；首个远程配对者为 Owner、后续 Member、上限 5 个授权、同指纹重配继承原授权；`recoveryCode` → 403 `invalid_recovery` 且不清空授权；`invite` → 403 `invalid_invite`；授权表按客户端公钥指纹索引、令牌仅存哈希；本机可刷新配对码、撤销单个/全部授权、一键停止节点；本机操作员权限始终高于远程 | 停止节点后端口与 mDNS 在 1 s 内关闭；重启 Console 后节点默认不自动启动（可配置例外，默认关），节点启动后复用上次端口；配对/撤销日志已脱敏且无配对码；配对码错误 5 次进入冷却并返回 `pair_locked`；带 `recoveryCode` 的请求返回 `invalid_recovery` 且授权数不变；Windows 防火墙被拒时给出明确提示 |
| PCM-FR-20 | 远程观看接入：安卓与 PC 观看端零改动接入（P0） | 节点严格实现 §5.7 接口子集，使已发布安卓 App 与其它 PC Console 无需改动即可：mDNS 自动发现、**扫码 `quietsentry://pair`**（安卓先按 `port` 调 `/api/info` 强校验 `fp == info.id`，再按 `info.tlsPort` 注册 TLS pin）或手动输入 `https://IP:端口` + 配对码完成配对 → 查看实时 MJPEG（主/子码流，`GET /api/live?quality=`，边界 `quietsentry-frame`）→ 获取快照兜底 → 查看状态（电量等映射见 §5.7.2）→ 最多 5 路并发，第 6 路 429 `too_many_viewers`；`/api/events` 返回空列表以兼容安卓侧栏；警报/手电/对讲返回 501 `unsupported_on_pc`；发现结果剔除本机节点 | 安卓真机完成扫码配对与手动配对、观看、快照、暂停、变倍、越界拒绝；PC Console 完成配对与拉流；`GET /api/live` 首帧 P95 ≤ 2.0 s；连续 5 路并发 10 分钟无断流、CPU ≤ 25%；不修改 Android 任何代码 |
| PCM-FR-21 | PC 摄像头远程控制与权限边界（P0） | 远程可控：数字变焦 `POST /api/camera/zoom`（1.0–4.0；**越界 400 `zoom_out_of_range`、非法值 400 `bad_zoom`，不收敛不改倍率**；成功 200 `{"ok":true,"camera":{…}}`；未采集 409 `not_running`）、暂停采集 `POST /api/pause`（仅 Owner，Member/Guest 403 `owner_required`，未开启 409 `not_running`，已暂停幂等 200，失败 503 `pause_failed`）；P0 单摄像头时 `/api/camera` 返回 `canSwitch=false`，`/api/camera/switch` 返回 400 `lens_unavailable`（未采集 409 `not_running`）；仅本机可恢复采集、解除遮罩、启停节点、刷新配对码、撤销全部授权；遮罩期间 `/api/snapshot` 200 黑帧 + `X-Masked: 1`、`/api/live` 输出黑帧不断流；暂停期间 409 `paused`；403 `owner_required` 不得被归类为 `auth_expired`；所有远程操作写 `CAMERA` 日志并进入设备时间线 | 远程暂停后本机横幅出现且必须本机点击恢复；Member 调 `/api/pause` 收到 403 `owner_required` 且主状态保持在线、不触发重连/授权过期；变焦 1.0/4.0 成功、0.5/9.0 返回 400 `zoom_out_of_range` 且倍率不变、记 `E_CAM_ZOOM_REJECTED`；遮罩期间快照返回 200 黑帧；远程操作响应 ≤ 300 ms（局域网）；日志中无令牌/配对码/画面 |
| PCM-FR-22 | PC 摄像头与连接监控融合（P0） | 本机 PC 摄像头作为第 5 类设备卡片出现在总览与连接监控（名称「本机 · PC 摄像头」，角色「本机」）：展示节点/采集状态、RTT（本机通道可显示「本机」）、码率、接入数 `watching/5`、最近心跳、60 次探测条；本机节点停止→`offline` + `E_CAM_NODE_STOPPED`（不自动重连、不弹离线告警）；摄像头不可用→工况 `camera_unavailable` + 对应原因；日志中心新增 `CAMERA` 类别过滤并可选「本机 · PC 摄像头」设备；诊断包追加节点状态、端口、TLS 指纹、观看端计数与最近 CAMERA 日志（不含画面） | 卡片状态与 PC 摄像头页面一致；开启/停止节点、暂停/恢复、遮罩、观看端接入/断开均在 1 个模拟周期内反映到卡片与日志；诊断包敏感词扫描 0 命中 |

### 7.3 P1 需求（三期之后首批迭代）

| 编号 | 名称 | 说明 |
| --- | --- | --- |
| PCM-FR-11 | 状态推送通道（P1） | 评估 Android 端新增 SSE/长连接推送 `/api/events/stream` 或复用 WebSocket，将 PC 轮询周期从 2 s 降为「推送为主 + 30 s 兜底探测」；必须向后兼容旧 APK（探测 404 时回退轮询） |
| PCM-FR-12 | 历史趋势（P1） | 24 h / 7 d 延迟与可用率趋势、CSV 导出、按天可用率条 |
| PCM-FR-13 | 跨网访问指引（P1） | 引导用户使用 WireGuard / Tailscale 等自有通道访问局域网设备（含 PC 摄像头节点）；Console 只检测「本机是否在 VPN 网段」并提示，不内置服务器或账号 |
| PCM-FR-14 | 告警规则与免打扰（P1） | 用户自定义阈值（延迟/电量/温度）、免打扰时段、离线通知开关；延续本地通知边界 |
| PCM-FR-15 | 多设备编排与分组（P1） | 设备分组、分组总览、按分组切换同屏布局 |
| PCM-FR-23 | PC 多摄像头切换与画质设置（P1） | 枚举多台 PC 摄像头，按枚举顺序映射为 `front`/`back` 供安卓观看端循环切换（`/api/camera/switch`），本机可选分辨率/帧率；`/api/status.camera.canSwitch=true` |
| PCM-FR-24 | PC 摄像头本机事件与片段（P1） | 运动/画面变化检测、快照存档、事件列表与 `/api/thumbnail`、`/api/clip` 回放（最多 2 路并发下载，429 `clip_busy`）；事件进入错过事件摘要 |

### 7.4 P2 规划

| 编号 | 名称 | 说明 |
| --- | --- | --- |
| PCM-FR-16 | 可观测性插件 / 只读 API（P2） | 参考 KDE Connect 插件模型与 Uptime Kuma 推送方式，开放本机只读状态 API 与采集插件 |
| PCM-FR-17 | 预测性提醒（P2） | 基于 7 天抖动/温度趋势的「建议更换摆放或接电」提示；输入仅本机数值样本，不引入云端训练 |
| PCM-FR-25 | PC 摄像头高级视频能力（P2） | 评估 H.264/WebRTC 低延迟传输、RTSP/ONVIF 拉流接入、多路同屏与云台 PTZ；不改变无云端中继边界 |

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
- 键盘操作：`1/2/3/4` 切换四个视图（总览 / 连接监控 / PC 摄像头 / 日志中心），`J/K` 上下选择设备卡，`Enter` 打开详情，`Esc` 关闭抽屉/弹窗，`/` 聚焦日志搜索框。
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
| 把 PC 摄像头当监控用 | 只能看手机，电脑摄像头闲置 | 一键启用本机摄像头预览；开启节点后手机扫码/配对即看，另一台 PC 通过 mDNS 发现即看 |

### 8.5 PC 摄像头体验

- **一屏完成三件事**：左侧看本机画面与控制（暂停/遮罩/变焦），右侧看「节点服务 + 接入地址 + 配对码 + 在线观看端」，下方给安卓/PC 接入步骤；用户不需要理解 mDNS、端口或证书。
- **状态显性**：节点未启动、相机未开启、隐私遮罩、被远程暂停、被占用、无权限各自有独立文案与颜色，不混成一句「不可用」。
- **权限边界可感知**：远程暂停后界面明确显示「需在本机确认恢复」，不提供远程恢复按钮；遮罩时预览区与缩略图均为黑底提示，不泄露画面。
- **零配置接入引导**：安卓端提示「打开 QuietSentry → 设备列表 → 发现本机或扫码/输入地址 → 输入 6 位配对码」；PC 端提示「添加设备 → 选择发现到的本机或手动输入 IP:端口 → 核对指纹并输入配对码」。
- **异常可恢复**：无权限给「打开 Windows 相机设置」按钮；被占用给「重试」；拔出让插回后自动恢复；端口被占用给占端口提示，不阻塞本机预览。

---

## 9 功能扩展路线图

| 阶段 | 时间窗（相对本期） | 范围 | 退出条件 |
| --- | --- | --- | --- |
| P0 · 连接监控闭环 + PC 摄像头（本期） | 第 1–2 周 | PCM-FR-01 ~ PCM-FR-10、PCM-FR-18 ~ PCM-FR-22；总览、连接监控、PC 摄像头、日志中心四视图与设备详情抽屉；单文件 Demo 作为视觉基线 | §13 验收项全部通过；性能与安全指标实测达标；安卓真机与 PC 观看端接入通过 |
| P1 · 遥测深化与推送 | 第 3–6 周 | 状态推送通道（SSE/长连接，兼容旧 APK）、历史趋势图表（24 h/7 d）、告警规则与免打扰、VPN 通道指引、多设备分组、PC 多摄像头切换（PCM-FR-23）、PC 本机事件与片段（PCM-FR-24） | 旧 APK 回退轮询通过；7 d 降采样数据完整；VPN 指引不影响无账号边界；多摄像头兼容通过 |
| P2 · 生态与智能化 | 第 7 周起（季度规划） | 只读 API 与采集插件、预测性提醒、多机位编排模板、PC 摄像头高级视频能力（PCM-FR-25） | 安全评审通过；不引入云依赖 |

> 后续功能（历史数据图表、多设备管理、告警推送等）均已在 P1/P2 给出编号与验收口径，不在 P0 提前实现。

---

## 10 UI / UX 规范

### 10.1 信息架构与布局

- **全局骨架**：左侧导航 240 px（品牌区 + 四个一级入口：`总览`、`连接监控`、`PC 摄像头`、`日志中心` + 底部版本信息）｜顶部栏 64 px（页面标题、全局状态胶囊、演示/操作按钮）｜内容区 12 列栅格，列间距 16 px，内边距 24 px，最大内容宽度 1440 px 居中。
- **总览页**：第一行 4 张 KPI 卡（等宽 3 列）；第二行左 8 列设备卡网格（2 列 × N 行，含本机 PC 摄像头时共 5 台）、右 4 列「实时链路曲线」；第三行「最新日志」预览列表（8 行）与「错过事件」摘要位（有摘要时置顶显示）。
- **连接监控页**：左侧 280 px 设备选择列表；右侧为主区：状态条（StateRibbon）→ 重连面板 → 连接信息与状态字段 → 状态迁移时间线。
- **PC 摄像头页**：第一行左 8 列「本机摄像头画面」（16:9 预览舞台 + 状态叠加 + 底部控制条：开/关摄像头、暂停/恢复、隐私遮罩、镜像、变焦滑杆）与右 4 列「PC 摄像头节点」（服务开关、接入地址、mDNS 名称、**配对身份指纹（id/fp）与 TLS 证书指纹（tlsFingerprint）分列展示**、**配对二维码（`quietsentry://pair?host=&port=&code=&fp=`）与 6 位配对码及刷新**、端口（已持久化）、观看并发、模拟安卓/PC 接入按钮）；第二行左 8 列「正在观看（n/5）」列表与右 4 列「远程控制（观看端视角）」（含变焦 2.0× 与越界 0.5×/9.0× 入口）；第三行 2 列「安卓观看端接入步骤」与「PC 观看端接入步骤」；异常/暂停/遮罩时预览舞台顶部显示横幅提示。
- **日志中心页**：顶部吸顶筛选栏（级别胶囊、设备下拉、类别下拉、搜索框、自动滚动开关）→ 日志列表（虚拟滚动，行高 44 px）；设备与类别下拉包含「本机 · PC 摄像头」与 `CAMERA`。
- **设备详情**：右侧 480 px 抽屉（`role="dialog"`，`aria-modal="true"`），宽度 ≤ 768 px 视口时变为全宽底部抽屉；PC 摄像头详情追加「摄像头节点」区块（当前摄像头、变焦、观看端列表、配对码状态不含实际配对码）。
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
| **PC 摄像头画面（CameraStage）** | 16:9 圆角舞台，最小高 320 px；优先显示真实摄像头画面（`<video>` 或 Rust 推帧），未授权/无设备时显示模拟画面或原因空态；左上状态胶囊（采集中/已暂停/隐私遮罩/不可用），右上 `640×480 · 10 fps · 1.6 Mbps`；底部控制条高 56 px：开/关摄像头、暂停/恢复、隐私遮罩、镜像、变焦滑杆（1.0–4.0） | 遮罩时舞台整幅纯黑 + 锁图标提示，不显示真实旧帧（相机仍在采集、对外输出黑帧）；暂停时显示暂停横幅；远程暂停时恢复按钮仅显示「本机确认恢复」；所有按钮键盘可达 |
| **节点与观看列表（ViewerList）** | 每行高 52 px：平台图标（安卓/PC）+ 观看端名称 + 角色徽标 + 延迟/码率 + 当前镜头/倍率 + 断开按钮；顶部显示 `观看 2 / 5` 与 `E_CAM_VIEWER_LIMIT` 提示；空态「暂无观看端，等待安卓或 PC 接入」 | 接入/断开 1 个周期内更新；满 5 路时「模拟接入」按钮禁用并提示已满 |
| **接入引导卡（RemoteAccessCard）** | 两列卡片：安卓观看端步骤（含扫码路径说明：先 `/api/info` 强校验 `fp == id`，再按 `tlsPort` 注册 pin）、PC 观看端步骤；包含 mDNS 名称、`https://IP:端口`（一键复制）、TLS 证书指纹、配对二维码与配对码有效期倒计时 | 复制地址不带令牌；配对码仅本机显示并在过期后显示「已过期，点击刷新」；二维码内容随配对码刷新而变化 |
| **模拟控制条（仅 Demo）** | 顶部栏右侧的「演示控制」分组：模拟断网、模拟高延迟、恢复全部、自动波动开关；PC 摄像头页另有「启用本机摄像头（浏览器授权）」「模拟安卓端接入」「模拟 PC 端接入」 | 仅在 Demo 中出现，产品中对应真实按钮与真实摄像头接入；用于评审时验证状态切换与远程接入 |

### 10.4 状态文案模板

| 场景 | 标题（≤10 字） | 副文案（≤30 字） | 主操作 |
| --- | --- | --- | --- |
| 在线 | 在线 | 延迟 32 ms · 码率 1.2 Mbps | 查看详情 |
| 波动 | 在线 · 波动 | 最近 3 次延迟偏高，画面可能卡顿 | 查看日志 |
| 重连中 | 重连中 · 第 3 次 | 2 秒后重试；已离线 6 秒 | 立即重试 |
| 离线 | 离线 | 连续 5 次探测失败或离线超过 15 秒，正在低频重试 | 检查设备与网络 |
| 已暂停 | 已暂停 | 由 Owner 在设备端暂停，恢复需本机确认 | 查看详情 |
| 隐私遮罩 | 隐私遮罩 | 设备端已遮罩，输出整幅黑帧（链路仍正常） | 查看详情 |
| 授权过期 | 授权过期 | 令牌失效，请重新配对 | 重新配对 |
| 采集异常 | 采集疑似中断 | 链路正常，但心跳 72 秒未刷新 | 去设备端检查 |
| 摄像头未开启 | 摄像头未开启 | 本机摄像头已关闭，点击开启可本地预览 | 开启摄像头 |
| 节点未启动 | 本机节点已停止 | 端口与 mDNS 广播已关闭，远程观看不可用 | 启动节点 |
| 摄像头被占用 | 摄像头被占用 | 其它程序正在使用摄像头，请关闭后重试 | 重试 |
| 无摄像头权限 | 需要相机权限 | 请在 Windows 设置中允许桌面应用访问相机 | 打开设置 |
| 远程暂停 | 已被远程暂停 | 观看端请求暂停采集，恢复需在本机确认 | 本机确认恢复 |
| 隐私遮罩开启 | 隐私遮罩中 | 仍采集但画面整幅涂黑，解除仅可在本机操作 | 解除遮罩 |
| 观看已满 | 观看已满 5/5 | 新的远程观看端会被拒绝，断开一路后可恢复接入 | 查看观看端 |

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
| NFR-PCM-01 | 状态轮询周期与单次超时 | 2000 ms / 1500 ms | 同一设备串行探测，同一时刻最多 4 台设备并发。**连接预算**：4 台远端设备 × 每 2 s 1 次 = 2 次/秒短连接，单连接存活 < 1.5 s，每台设备同一时刻至多 1 个状态连接（约占设备端 `MAX_CLIENTS=32` 的 3%）；直播（每观看端 1 条长连接）与事件拉取走独立连接，不计入状态连接数；通信为请求-响应，服务器每连接一请求后关闭 |
| NFR-PCM-02 | 状态变化可见时延 | P95 ≤ 2.0 s | 从设备端状态变化到总览可见 |
| NFR-PCM-03 | 冷启动到总览可交互 | P95 ≤ 2.0 s（30 次） | 与 PC 基线 NFR-01 同口径 |
| NFR-PCM-04 | 轮询资源开销 | 4 台设备平均 CPU ≤ 1%，工作集增量 ≤ 80 MB | 2 s 节奏下测 30 分钟 |
| NFR-PCM-05 | 24 h 长稳 | 内存增长 ≤ 50 MB，0 崩溃，0 连接泄漏 | 隔离环境 + 模拟设备 |
| NFR-PCM-06 | 日志与列表性能 | 5000 条筛选 ≤ 200 ms；列表滚动 ≥ 55 fps | 虚拟滚动 |
| NFR-PCM-07 | 图表重绘 | 单帧 ≤ 8 ms | Canvas 2D，60 s 窗口 30–1800 点 |
| NFR-PCM-08 | 诊断包导出 | 500 条日志 + 180 样本 ≤ 500 ms | Markdown + JSON |
| NFR-PCM-09 | PC 摄像头本机预览 | 首帧 ≤ 1.5 s；预览 ≥ 15 fps（640×480）；4 核 CPU 增量 ≤ 8%；内存增量 ≤ 30 MB | Rust 直接采集推帧，不经 HTTP 回环 |
| NFR-PCM-10 | PC 摄像头远程观看 | LAN HTTPS 首帧 P95 ≤ 2.0 s；主码流 640×480@10 连续 10 分钟无断流；5 路并发时发送进程 CPU ≤ 25% | 与 Android 码流口径一致，复用同一编码帧 |
| NFR-PCM-11 | PC 摄像头资源释放 | 关闭摄像头/停止节点/退出 Console 后 1 s 内释放相机句柄与监听端口；连续启停 50 次无句柄泄漏 | 任务管理器与端口探测验证 |
| NFR-PCM-12 | PC 摄像头可恢复性 | 睡眠唤醒、USB 拔出重插、权限变更后 5 s 内检测到并可恢复（用户点击或自动重开）；异常路径 0 崩溃 | 故障注入表 §6.6 全覆盖 |
| NFR-PCM-13 | 探测退让（排队降级） | 若某设备连续 5 次探测中 ≥ 2 次在 1500 ms 内未返回且属于设备端串行排队（设备端日志/响应慢而非网络不可达），Console 自动把该设备探测间隔回落到 3000 ms 并在设备卡与详情标注「已降频」；连续 10 次成功后恢复 2000 ms；不得因此把设备误判为离线 | 面板注入排队延迟验证：不误判离线，恢复后自动回到 2 s |

### 11.2 安全与隐私

| 编号 | 要求 |
| --- | --- |
| NFR-PCM-S1 | 默认本地直连，无账号、无云中继、无遥测上报；监控样本与日志仅落本机 |
| NFR-PCM-S2 | 已配对设备强制 HTTPS，且**必须先完成真实证书 pin 校验后才发送令牌**（`curl --pinnedpubkey sha256//<base64>` 或 Rust TLS 校验证书并比对 `tlsFingerprint`）；HTTP-only 设备显示不安全且不发送令牌。现状 `curl --insecure` + 应用层字符串比对不算满足本项（F-13，实施前置修复） |
| NFR-PCM-S3 | 令牌仅存 Windows Credential Manager/DPAPI；SQLite、localStorage、日志、诊断包、崩溃转储中 0 明文令牌与配对码 |
| NFR-PCM-S4 | 日志与诊断包统一脱敏；导出前二次扫描，命中敏感模式即中止并提示 |
| NFR-PCM-S5 | 指纹变化或令牌被撤销（HTTP 401）立即停止访问并清除界面敏感状态；不自动重试；HTTP 403 业务拒绝（`owner_required` 等）不触发停连（§6.1） |
| NFR-PCM-S6 | 前端仅通过 Tauri IPC 调用白名单命令；不开放任意 shell、任意文件系统或网络访问能力 |
| NFR-PCM-S7 | PC 摄像头节点默认关闭，仅本机用户显式开启；停止节点 1 s 内关闭监听端口并注销 mDNS，不启用 UPnP/NAT 穿透 |
| NFR-PCM-S8 | PC 摄像头远程访问强制 HTTPS；节点侧不判 pin，但敏感接口一律要求有效令牌、HTTP 端口仅开放 `/api/info`（其余 403 `https_required`）；**配对身份密钥对（secp256r1）、TLS 证书与私钥、端口均持久化**；配对码 5 分钟过期、一次性使用、同一码连续失败 5 次冷却 30 s（403 `pair_locked` + `retryAfterSec`）；`recoveryCode` 一律 403 `invalid_recovery` 且不清空授权；`invite` 一律 403 `invalid_invite`；令牌仅存 SHA-256 哈希并常量时间比对，不写日志 |
| NFR-PCM-S9 | 远程只能观看/数字变焦/暂停；恢复采集、解除遮罩、启停节点、刷新配对码、撤销授权仅本机可操作；远程操作全程审计 |
| NFR-PCM-S10 | P0 摄像头画面不落盘、不上传；诊断包不含帧数据；日志与导出中配对码、令牌、`?token=` 一律脱敏 |

### 11.3 兼容性与可靠性

- 操作系统：Windows 10 22H2 x64 与 Windows 11 x64；WebView2 当前稳定版。其余平台沿用 PC 基线（P2）。
- 最低分辨率 1366×768 可完整使用；1024×768 下侧栏折叠、单列无横向溢出。
- 设备端兼容：现有已发布 Android APK（不新增接口依赖）；`tlsPort=0` 的 HTTP-only 设备走 `insecure` 状态提示。
- 网络异常：断网、睡眠唤醒、路由器重启、AP 隔离、mDNS 丢包均应可恢复或给出人工入口；手动地址入口始终保留。
- 稳定性：100 次连续断连-重连注入 0 崩溃、0 未关闭连接（对照 PC 基线 NFR-12）。
- PC 摄像头硬件与系统：内置/USB UVC 摄像头；需 Windows 10 22H2 / Windows 11 相机隐私权限（设置 → 隐私和安全性 → 相机 → 允许桌面应用访问相机）；不依赖厂商私有 SDK；Windows 防火墙首次启动需用户允许专用网络入站。
- PC 摄像头节点端口：HTTP 8080–8099（**从 8081 起**，与安卓 `DeviceServer` 同口径避开常见 8080 冲突）、HTTPS 8443–8462，按序取空闲端口并**持久化**；重启优先复用上次端口，仅被占用时顺延并在界面显示实际端口与「已配对观看端需重新核对指纹/配对」提示。
- 安卓扫码兼容：节点二维码必须为 `quietsentry://pair?host=<ip>&port=<httpPort>&code=<6位>&fp=<配对身份指纹>` 四参数格式（`PairingQr.kt` 缺一即拒绝）；`/api/info.id` 必须等于二维码 `fp`（配对身份指纹），`tlsFingerprint` 独立颁发并在 `info.tlsPort` 上提供。

### 11.4 数据保留

| 数据 | 位置 | 保留策略 |
| --- | --- | --- |
| 实时探测样本 | 内存环形缓冲 | 每设备 1800 点（2 s × 1 h）；重启不恢复 |
| 分钟级降采样 | SQLite | 每设备 1440 点（24 h），按 1 min 聚合均值/最大值 |
| 连接日志 | 内存 + 本地日志文件 | 每设备 5000 条或 24 h 滚动（先到为准）；含 `CAMERA` 类别 |
| 事件缓存 | 沿用一期 | 不因本期改变 |
| PC 摄像头画面 | 仅内存帧缓存（主/子码流各 1 帧） | 不落盘、不上传；关闭相机/停止节点即清空；P0 不保存快照文件 |
| PC 摄像头节点授权 | Windows Credential Manager / 本机配置（令牌哈希 + 配对身份密钥对 + TLS 证书与私钥 + 持久化端口） | 最多 5 个远端授权（按客户端公钥指纹索引）；停止节点不自动清除授权（用户可一键清除全部）；重启 Console 后节点默认关闭但授权、身份密钥、证书与端口保留 |
| 确定性常量 | Rust/TS 共享配置 | 统一常量：`POLL_MS=2000`、`PROBE_TIMEOUT_MS=1500`、`JITTER_RTT_MS=150`、`OFFLINE_MS=15000`、`OFFLINE_MISS=5`、`RECONNECT_MAX_ATTEMPTS=10`、`STALE_PROBE_MS=30000`、`HEARTBEAT_WARN_MS=60000`、`HEARTBEAT_ERROR_MS=180000`、`BACKOFF_BASE_MS=500`、`BACKOFF_MAX_MS=8000`；PC 摄像头：`CAM_MAIN="640x480"`、`CAM_SUB="320x240"`、`CAM_FPS=10`、`CAM_PREVIEW_FPS=15`、`CAM_ZOOM_MIN=1.0`、`CAM_ZOOM_MAX=4.0`、`CAM_ZOOM_STEPS=[1,1.5,2,2.5,3,3.5,4]`、`CAM_MAX_VIEWERS=5`、`CAM_PAIR_CODE_TTL_MS=300000`、`CAM_PAIR_CODE_MAX_FAILS=5`、`CAM_PAIR_CODE_COOLDOWN_MS=30000`、`CAM_RETRY_BUSY_MS=3000`、`PC_NODE_HTTP_RANGE=8080-8099（从 8081 起顺延，同 Android DeviceServer）`、`PC_NODE_HTTPS_RANGE=8443-8462` |

---

## 12 测试用例建议

| 编号 | 类型 | 场景与步骤 | 预期结果 |
| --- | --- | --- | --- |
| TC-01 | 功能 | 启动 Console，局域网内有 1 台已配对设备在线 | 总览 2 s 内显示「在线 1/1」，延迟/码率/电量/心跳年龄有值，设备卡进入 `online` |
| TC-02 | 异常 | 关闭路由器 mDNS 或阻断 UDP 5353，点击发现 | 3 s 后超时，显示「未发现设备」并给出手动输入 IP+端口入口 |
| TC-03 | 安全 | 替换设备证书后重连（或先替换 Console 侧已 pin 指纹再连接） | **在发送任何令牌之前**即被真实证书 pin 校验拦截（curl 握手/HTTP 层失败或 `--pinnedpubkey` 失败），状态 `insecure`/`error`，原因 `E_FINGERPRINT_MISMATCH`，不自动重连、日志显示未发送令牌 |
| TC-04 | 异常 | 设备在 5 次探测内恢复（1–2 次 miss） | 卡片短暂出现「波动」角标 + WARN 日志，不弹通知，状态回 `online`，无「错过事件」卡 |
| TC-05 | 功能 | 模拟延迟持续 180 ms 超过 6 s | 卡片出现「波动」角标，实时曲线触碰 150 ms 阈值带，日志含 `E_LINK_JITTER` |
| TC-06 | 功能 | 断网 8 s：观察重连过程 | 连续 2 次 miss 进入 `reconnecting`，倒计时依次 0.5/1/2/4 s，恢复后记 `E_RECOVERED` 与离线时长 |
| TC-07 | 边界 | 持续断网 20 s | ≥15 s 或 miss ≥5 判 `offline`，发 1 次本地通知；同原因 60 s 内不重复通知 |
| TC-08 | 边界 | 持续断网 90 s 后恢复 | 10 次重试后转 30 s 低频探测（界面注明「已转为低频探测」）；恢复后自动回 `online` |
| TC-09 | 安全 | 设备端撤销令牌（Owner 踢出） | 探测 401 → `auth_expired`，停止自动重连，引导重新配对 |
| TC-09b | 安全 | Member 视角调用 `POST /api/pause` 收到 403 `owner_required` | 主状态保持 `online`、不进入重连、不转 `auth_expired`；写 WARN 日志 `E_AUTH_DENIED` 并提示「仅 Owner 可执行」 |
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
| TC-20 | 兼容 | Demo 在断网环境用 Chrome、Edge 打开（主要验收）；Firefox/Safari 列为加分走查项 | Chrome/Edge 无外链请求且全部交互可用；Firefox/Safari 若有差异记录问题单，不阻塞本期验收 |
| TC-21 | 功能 | 在 PC 摄像头页点击「开启摄像头」并授权 Windows 相机权限 | 1.5 s 内出现本机预览；状态显示分辨率/帧率/码率；设备卡出现「本机 · PC 摄像头」并在线；日志含 `E_CAM_*` 采集开始记录 |
| TC-22 | 异常 | 在 Windows 设置中关闭桌面应用相机权限后开启摄像头 | 预览区显示「需要相机权限」与打开设置指引；日志 `E_CAM_PERMISSION_DENIED`；不崩溃，设备卡工况 `camera_unavailable` |
| TC-23 | 异常 | 用相机/会议软件独占摄像头后开启；关闭占用软件后重试 | 首次提示「摄像头被占用」与重试；关闭占用软件后重试成功；日志 `E_CAM_BUSY` |
| TC-24 | 异常 | 采集过程中拔出 USB 摄像头，再重新插入 | 拔出后停止推流、设备卡离线并提示 `E_CAM_DISCONNECTED`；重插后自动重新打开并回在线；0 崩溃 |
| TC-25 | 功能 | 启动 PC 摄像头节点，用安卓已发布 APK **扫描本机「PC 摄像头」页二维码**配对；再分别用局域网 mDNS 发现 + 输入配对码、手动 `https://IP:端口` + 配对码各做一次 | 二维码内容为 `quietsentry://pair?host=&port=&code=&fp=` 四参数；安卓先调 `/api/info` 且 `info.id == fp`（配对身份指纹）校验通过，再按 `tlsPort` 注册 TLS pin 并配对成功（首个为 Owner）；实时画面首帧 ≤ 2 s；快照正常；三次路径均未修改安卓端任何代码 |
| TC-26 | 功能 | 用另一台 PC Console（或现有 PC 观看链路）通过 mDNS 或手动 `https://IP:端口` + 配对码接入 PC 摄像头节点 | 指纹核对一致后配对成功，实时拉流与快照正常；PC 端设备详情显示主机地址、TLS 端口、TLS 证书指纹与状态字段；本机发现列表不出现「本机的 PC 摄像头」可添加项（自发现过滤） |
| TC-27 | 功能 | 安卓观看端选择 1.0× / 2.0× / 4.0× 变焦，并请求 0.5× 与 9.0× 越界；Owner 触发暂停；Member 触发暂停 | 1.0/2.0/4.0 返回 200 `{"ok":true,"camera":{…}}` 且所有观看端同步；0.5× 与 9.0× 返回 400 `zoom_out_of_range`、倍率保持不变、日志 `E_CAM_ZOOM_REJECTED`（不收敛）；Owner 暂停后主机横幅出现且需本机确认恢复；Member 收到 403 `owner_required` 且不触发停连 |
| TC-28 | 安全 | 开启隐私遮罩；再尝试从安卓/PC 拉快照与实时流 | 主机预览整幅黑帧 + 锁图标；`/api/status masked=true`；`/api/live` 不断流、继续输出黑帧；`/api/snapshot` 返回 200 黑帧 + `X-Masked: 1`（不返回 409）；远程无法解除遮罩；本机解除后恢复真实画面 |
| TC-29 | 边界 | 同时建立第 1–6 路远程观看；断开 1 路后再接 1 路 | 前 5 路正常；第 6 路收到 429 `too_many_viewers` 且主机日志 `E_CAM_VIEWER_LIMIT`；断开 1 路 1 s 内名额释放，第 7 次可接入 |
| TC-30 | 安全/兼容 | 启动节点记录端口 → 停止节点后检查端口/mDNS → 重启 Console 并启动节点 → 导出诊断包 | 停止 1 s 内端口关闭、mDNS 注销、远程连接断开；重启 Console 节点默认关闭；再次启动**复用上次持久化端口**；诊断包含节点状态与 CAMERA 日志且敏感词扫描 0 命中、不含画面帧与配对码 |
| TC-31 | 安全 | 安卓端在配对码错误时自动带 `recoveryCode=<同一码>` 重试；另发送带 `invite` 的请求 | 两次均 403 `invalid_recovery` / `invalid_invite`（非 400 `bad_json`）；既有授权数不变、已配对观看端不受影响；日志写 `E_CAM_PAIR_REJECTED` |
| TC-32 | 安全 | 同一配对码连续输错 5 次后输入正确码；等待 30 s 后再输入正确码 | 第 5 次失败后进入冷却，期间即使正确码也返回 403 `pair_locked` + `retryAfterSec`；本机页显示冷却倒计时；日志 `E_CAM_PAIR_LOCKED` 且不含配对码；冷却结束后正确码配对成功 |
| TC-33 | 功能 | 本机节点运行中，在 Console 点击发现设备；尝试对本机节点发起配对 | 发现列表不包含本机 PC 摄像头（`fp == 本机配对身份指纹` 被剔除）；设备卡仍只有 1 张「本机 · PC 摄像头」；不产生自我配对记录 |
| TC-34 | 兼容 | 检查节点 HTTP 端口与 HTTPS 端口的行为差异 | HTTP 端口 `/api/info` 可访问；HTTP 端口访问 `/api/pair`、`/api/status`、`/api/live`、`/api/snapshot` 返回 403 `https_required`；HTTPS 端口未带令牌访问敏感接口返回 401；`/api/integration` 恒 200 `{"enabled":false}` 且无 Basic 通道 |

---

## 13 验收与交付物

### 13.1 文档验收

- 每条 PCM-FR 均有说明、规则与可验证的验收标准；P0/P1/P2 边界清晰无冲突。
- 阈值、周期、超时、状态字典、原因码全文唯一口径，与实现常量表（§11.4）一致。
- 架构图、时序图、接口清单与仓库代码事实一致（端口、字段名、枚举值均可回溯到源文件）。
- 竞品事实标注来源与日期，商业条款不引用未经核实的价格。

### 13.2 Demo 验收

- 单文件 `.html`，无任何外部 CDN、字体、脚本、图片链接；离线双击可打开。
- 包含：核心监控数据卡片（4 张 KPI）、连接状态指示器与设备卡（含第 5 台「本机 · PC 摄像头」）、实时曲线（Canvas）、状态机与重连进度、模拟日志列表与筛选、设备详情弹窗/抽屉、**PC 摄像头视图（本机预览 + 可选真实摄像头授权 + 暂停/遮罩/变焦/镜像 + 节点服务启停 + 接入地址/指纹/配对码 + 安卓/PC 观看端模拟接入与断开 + 远程控制模拟 + 接入步骤）**、演示控制（模拟断网/高延迟/恢复全部/自动波动）。
- 通过原生 JS 模拟数据波动与状态切换，状态变化有过渡动画，支持 `prefers-reduced-motion`；PC 摄像头优先尝试浏览器 `getUserMedia`（用户主动点击后授权），失败/无设备时自动回落到本地模拟画面并在界面标注「模拟画面」，不阻断评审。
- 简体中文界面与中文代码注释；语义化标签与基本 ARIA。
- **Demo 时间口径（v1.2 明示）**：`1 tick = 1 s` 仅代表 1 个探测周期，离线判定用 tick 计数（15 个 tick），用于演示状态机流转；产品口径以 §5.3 的 2000 ms 周期、15000 ms/5 次 miss 为准，Demo 时序不作为产品验收依据。
- **v1.2 Demo 新增**：节点面板展示配对身份指纹与 TLS 证书指纹两行、`quietsentry://pair?...` 二维码（示意，Canvas 自绘）与二维码内容文本；远程控制区提供 0.5×/9.0× 越界入口（返回 400 `zoom_out_of_range` 并记 `E_CAM_ZOOM_REJECTED`，倍率不变）；遮罩期间舞台整幅黑帧但继续采集（`/api/live` 不断流、快照 200 黑帧 + `X-Masked: 1`）。

### 13.3 交付物

| 交付物 | 路径 |
| --- | --- |
| 三期 PC 端监控 PRD（v1.3） | `docs/16-PC端监控PRD.md` |
| 单文件交互式 Demo（含 PC 摄像头视图，v1.2） | `docs/PRD-QuietSentry-PC-MONITOR-DEMO.html` |
| 文档索引登记 | `docs/README.md` |
| 既有缺陷前置修复（F-03，v1.2 随附） | `console/src-tauri/src/stream.rs`、`console/src/streamStore.ts`、`console/src/streamStore.test.ts` |

### 13.4 验证声明

- 本任务为文档与原型 Demo 交付：Demo 通过 `node --check` 脚本语法检查、无外链检查与 Chrome 无头渲染（0 控制台错误，关键 DOM 断言：5 张设备卡、KPI 有值、日志预览 8 行、PC 摄像头视图/模拟接入/遮罩/变焦越界）。v1.1 自检记录的 Edge 交互路径在 v1.2 未重复复核；Firefox/Safari 未验证。
- T09027 Chrome/Edge 走查补充（2026-12-18）：Chrome 158.0.8127.109 / Edge 159.0.4402.55 对 Demo 做 CDP 交互走查，四视图/日志/抽屉焦点/Esc/快捷键/模拟断网全链/错过事件摘要/Toast 均通过，0 控制台错误、0 外部请求；Firefox/Safari 本机未安装未走查（TC-20 加分项）。证据：`docs/evidence/t09027/report-review-2026-12-18.md` 与同目录截图。
- T09028 真机联调补充（2026-12-24）：真机 SM-G9980 + Console 生产构建经 USB adb forward + Tailscale relay 完成连接监控实测：配对短指纹（8 字节 SPKI 前缀）经真实 TLS 握手证书补全为 64 hex pin 成功；在线基线 RTT 474–623 ms，连续 3 次 >150 ms 触发 `E_LINK_JITTER`（quality=jitter）；移除转发后实测重连退避 0.5/1/2/4/8 s 封顶、满 10 次转 30 s 低频、连续 5 次失败转 offline；恢复转发后 30 s 低频探测自动恢复（`E_RECOVERED` 本次离线 62 秒，lastOfflineMs=62272）。同步修复 Console 两处缺陷：短指纹补全（`real_device.rs` `resolve_full_pin`）与 `apply_pin` 需 `--insecure` + `--pinnedpubkey` 组合（自签证书 schannel `SEC_E_UNTRUSTED_ROOT`）。`cargo test --offline`：`real_device::tests` 8 passed、`connection_monitor` 6 passed。证据：`docs/evidence/t09028/report-real-2026-12-24.md` 与 `data/` 快照。未实测：paused/masked/heat_stop/throttled/low_battery_stop/time_limit 设备侧注入、auth_expired（401）、E_FINGERPRINT_MISMATCH 真机注入、休眠、心跳 60/180 s（真机 heartbeatAt=0）、事件增量 since+nextCursor、60 s 通知冷却、诊断包脱敏、三端 Demo 一致性、码率（bitrateKbps=0）。
- F-03 修复：`vitest`（`streamStore.test.ts`，含边界与端点断言）通过、`tsc --noEmit` 通过；Rust 侧 `stream.rs` 单测已同步更新并在代码层面与 `REAL_DEVICE_BOUNDARY` 对齐，但本机未安装 Rust 工具链，`cargo test` 未能在本次执行（需在具备工具链的环境或 CI 复跑）。真实摄像头授权路径、真机安卓接入、Windows 本地通知、性能与长稳指标属于后续实施任务的验收范围，本文档不声称已实测。

---

## 14 风险与开放问题

| 风险/问题 | 影响 | 应对 | 状态 |
| --- | --- | --- | --- |
| 轮询周期从 3 s 缩短到 2 s 增加设备端连接数（`MAX_CLIENTS=32`） | 4 台远端设备 × 每 2 s 1 次 = 2 次/秒短连接，单连接存活 < 1.5 s；设备端每连接串行处理（T07198 排队），极端情况下探测可能排队超时 | 单设备串行、单请求 1.5 s 超时、最多 4 台并发；NFR-PCM-13 退让：5 次中 ≥2 次排队超时则回落 3 s 并标「已降频」，不误判离线；P1 以 SSE 推送替代 | 已定义预算与退让，待实施实测 |
| 部分老旧手机在息屏省电下 mDNS 广播失效 | 自动发现失败 | 手动 IP+端口兜底；详情显示发现方式 | 沿用一期策略 |
| 设备端心跳为 30 s 刷新，60 s 阈值仅 2 个周期，偶发延迟可能误报 | 误报「采集疑似中断」 | 60 s 只记 WARN 角标，180 s 才升级 ERROR 与通知 | 已定义 |
| PC 与设备时钟不一致 | 心跳年龄失真 | 使用 `serverTime - heartbeatAt`（同源设备时钟）计算 | 已消除 |
| Canvas 在高 DPI 与窗口缩放下的模糊 | 视觉质量 | `devicePixelRatio` 缩放 + 监听 resize 重算 | Demo 已验证 |
| 日志/样本长期增长 | 存储与内存 | 内存环形缓冲 + 24 h 降采样 + 5000 条滚动 | 已定义 |
| 是否需要 Android 端配合改动 | 工期 | P0 零 Android 改动；P1 推送通道须兼容旧 APK | 已确认 |
| Windows 相机隐私权限默认可能拒绝桌面应用 | 本机摄像头打不开 | 启动前检查并给「打开 Windows 相机设置」直达引导；无法打开时保留模拟/说明，不崩溃 | 已定义（§6.6） |
| 摄像头被会议软件等占用、USB 拔出、睡眠释放句柄 | 画面中断 | 明确的 `E_CAM_BUSY/E_CAM_DISCONNECTED` 状态与自动恢复策略；睡眠恢复后重新枚举 | 已定义（§6.6/§6.4） |
| PC 摄像头节点在公共 Wi-Fi 被扫描/尝试配对 | 隐私泄露 | 默认关闭；配对码 5 分钟过期、一次性、失败 5 次冷却；HTTPS + 指纹 pin；远程不可解除遮罩/恢复采集；可一键停止节点并清空授权 | 已定义（§6.3/§5.7） |
| PC 节点端口 8080–8099/8443–8462 被其它程序占用 | 节点启动失败或端口变更导致已配对观看端失效 | 端口**持久化**并优先复用；被占用才顺延并显示实际端口与「需重新核对指纹/配对」提示；全占用给 `E_CAM_PORT_BUSY`；不阻塞本机预览 | 已定义，待实施实测 |
| 现有 `stream.rs` 旧端点/`streamStore.ts` 边界不一致（F-03） | PC 观看端接入或分帧失败 | 修复为 `/api/live?quality=` 与 `quietsentry-frame`，更新两端单测 | **已修复（v1.2）** |
| 现有 Console 审计：`real_device.rs` 全部请求走 `curl --insecure`，`cert_pin.rs` 仅做字符串比对，无真实 TLS 校验；`DeviceStatus` 缺 `version`/`lastEventAt`/`camera` 三字段；`classifyDisconnect` 把 403 归为 `auth_expired` | 令牌可能在未校验证书的连接上发出（不符 §6.3 / NFR-PCM-S2）、详情抽屉字段不全、Member 被拒时误停重连 | 列入 PCM-FR-01~10 实施前置项：真实证书 pin（`--pinnedpubkey` 或 Rust TLS）、补齐三字段、按 HTTP 状态区分 401/403（附录 B F-13/F-21/F-26） | 已定义，待实施修复 |
| PRD 对 PC 节点身份/配对/遮罩/变焦的描述与安卓既有实现不一致（指纹混用、缺身份密钥、`recoveryCode` 误清授权、遮罩 409、变焦 clamp） | 按旧文实现会导致安卓扫码/配对失败或行为错乱 | v1.2 已按 `ScanPairActivity.kt`/`PairingQr.kt`/`CryptoBox.kt`/`TlsTrust.kt`/`DeviceServer.kt`/`LanFrameHub.kt` 逐条对齐（附录 B F-14~F-20） | 已修订 |
| 多摄像头映射为 front/back 与安卓 UI「前置/后置」文案不一致 | P1 多摄像头语义歧义 | P0 单摄像头 `canSwitch=false` 规避；P1 在接入引导中说明「摄像头 1/2」映射，必要时安卓端只增加显示文案（不破坏兼容） | 已定义（P1） |
| PC 摄像头编码/多路观看 CPU 占用 | 笔记本发热/卡顿 | 复用同一采集帧，主/子码流缩放一次；本机预览限频 15 fps；远程总发送 CPU ≤ 25% 指标纳入 NFR 与测试 | 待实施实测 |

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
- `app/src/main/java/com/quietsentry/app/DeviceServer.kt`（端口、路由、鉴权头、`/api/status` 21 字段、`/api/camera*`、MJPEG 边界 `quietsentry-frame`）
- `app/src/main/java/com/quietsentry/app/DeviceHttp.kt`、`LiveStreamer.kt`、`LiveViewActivity.kt`、`DeviceListActivity.kt`、`MediaClient` 相关（安卓观看端现有行为与兼容约束）
- `app/src/main/java/com/quietsentry/app/CameraControls.kt`（`front/back/external` 镜头键、变焦收敛与档位）
- `app/src/main/java/com/quietsentry/app/GuardState.kt`、`PowerGuard.kt`（`heartbeatAt` 30 s 刷新、`stoppedReason` 枚举）
- `app/src/main/java/com/quietsentry/app/LanDiscovery.kt`（`_quietsentry._tcp` 与 TXT `name/fp/https`）
- `console/src/crossStatus.ts`、`reconnectStore.ts`、`realDeviceStore.ts`、`App.tsx`（状态字典、错误码、退避公式、3 s 轮询现状）
- `console/src-tauri/src/stream.rs`、`real_device.rs`、`discovery.rs`、`pairing.rs`、`cert_pin.rs`（现有观看链路与 F-03 证据）
- `console/src/streamStore.ts`（`/api/live?quality=` 端点与边界常量 `qs-frame`，F-03 证据）

---

## 附录 A：Demo 元素与需求映射

| Demo 元素 | 对应需求 |
| --- | --- |
| 顶栏全局状态胶囊 | PCM-FR-01 |
| 4 张 KPI 数据卡（在线设备/平均延迟/探测成功率/24 h 事件数） | PCM-FR-01 |
| 设备卡（状态指示器、延迟/码率/电量、60 格 uptime 条、心跳年龄；第 5 台「本机 · PC 摄像头」） | PCM-FR-02 / PCM-FR-22 |
| 实时延迟/码率曲线（Canvas，阈值色带，当前值） | PCM-FR-03 |
| 状态机条、重连倒计时面板与迁移时间线 | PCM-FR-04 |
| 日志中心（级别/类别筛选、搜索、自动滚动暂停、单条详情；含 `CAMERA` 类别与本机摄像头设备） | PCM-FR-05 / PCM-FR-22 |
| 设备详情抽屉（连接信息、全量状态字段、最近事件；PC 摄像头节点区块） | PCM-FR-06 / PCM-FR-22 |
| 演示控制（模拟断网/高延迟/恢复全部/自动波动） | 仅用于验证 PCM-FR-04/07 的状态切换与日志流 |
| 演示通知条（顶部 Toast，模拟本地通知） | PCM-FR-07 |
| PC 摄像头视图：本机预览舞台、开/关摄像头、浏览器真实摄像头授权、暂停/本机确认恢复、隐私遮罩、镜像、数字变焦（1.0–4.0） | PCM-FR-18 / PCM-FR-21 |
| PC 摄像头节点面板：服务启停、mDNS 名称、接入地址、**配对身份指纹（id/fp）与 TLS 证书指纹（tlsFingerprint）分列**、端口（已持久化）、**配对二维码（`quietsentry://pair?...` 示意）与二维码内容**、6 位配对码与刷新 | PCM-FR-19 |
| 模拟安卓端/PC 端接入与观看列表（平台、角色、延迟、码率、镜头/倍率、断开） | PCM-FR-20 |
| 远程控制（观看端视角：变焦 2.0×、越界 0.5×/9.0× 拒绝、暂停、快照（遮罩时 200 黑帧）、切镜头校验） | PCM-FR-21 |
| 安卓/PC 接入步骤引导卡（含扫码路径与 `recoveryCode` 说明） | PCM-FR-20 |
| 摄像头 `CAMERA` 日志与停止/暂停/遮罩/满额提示 | PCM-FR-22 |

---

## 附录 B：全面评审结论与 v1.1 修订记录

> 评审范围：`docs/16-PC端监控PRD.md` v1.0、`docs/PRD-QuietSentry-PC-MONITOR-DEMO.html` v1.0，对照当前仓库代码（`DeviceServer.kt`、`CameraControls.kt`、`DeviceHttp.kt`、`LiveStreamer.kt`、`console/src-tauri/src/*`、`console/src/streamStore.ts`）与用户新增需求（PC 摄像头 + 安卓/PC 远程接入）。

| 编号 | 级别 | 发现（证据） | 处置（v1.1） |
| --- | --- | --- | --- |
| F-01 | 高 | PRD §1.1/§5.2 声称 `/api/status` 22 字段，实际表只列 20 项；`DeviceServer.handleStatus` 实际返回 21 项且包含 T09023 新增的 `camera` 对象（`DeviceServer.kt`） | 本文档 §1.1/§5.2 修正为 21 字段并补 `camera` 行；状态字段口径以代码为准 |
| F-02 | 高 | v1.0 未覆盖 T09023 的 `/api/camera`、`/api/camera/switch`、`/api/camera/zoom` 与安卓观看端镜头/变倍能力 | §5.1/§5.2/§5.7/§7.2 增加镜头与变焦契约；PC 摄像头 P0 支持 `/api/camera` 与 `/api/camera/zoom`，P1 多摄像头切换 |
| F-03 | 高 | `console/src-tauri/src/stream.rs::build_mjpeg_endpoint` 及单测仍生成 `/api/stream/{main|sub}.mjpeg`（Android `DeviceServer` 无此路由，运行期 `live_curl_command` 实际走 `/api/live?quality=`）；`console/src/streamStore.ts` 路径正确但 boundary 写 `qs-frame`，而 Android 服务端与 Rust `MjpegBoundaryParser` 都要求 `quietsentry-frame` | PRD §4.3/§5.1/§14 明确唯一端点与边界；作为 PCM-FR-18/20 前置修复项（建议单独建单修复 `stream.rs` 死代码/单测与 `streamStore.ts` 边界常量） |
| F-04 | 中 | §5.1 `/api/pair` 错误码列举不全，遗漏 `bad_json`、`missing_code`、`invalid_invite`；配对响应含 `serverPublicKey`、`expiresAt` 未完整说明 | §5.1 补齐 `pair` 响应字段与错误码；§5.7.1 定义 PC 节点同口径配对 |
| F-05 | 中 | §0/§4.1「不引入任何新的服务端组件 / 无服务端组件」与新增 PC 摄像头节点（本机局域网服务）冲突 | 改写为「不引入云端服务端组件」；架构图/职责表明确 `pc_camera_server` 为 Console 内置本机可关服务 |
| F-06 | 中 | Demo 使用的原因码 `E_DISCOVERED/E_PAIRED/E_PROBE_OK/E_HEARTBEAT_OK/E_LOW_FREQ/E_MISSED_SYNC/E_MANUAL_RETRY/E_STATE_SYNC/E_STREAM/E_AUTO_DEMO` 未登记在 PRD §5.6；`time_limit` 在 Demo 用 `E_COND_STOPPED` 而 PRD 无对应码 | §5.6 新增 `E_COND_TIME_LIMIT` 与「补充登记的正式原因码」清单；Demo `time_limit` 文案对齐 |
| F-07 | 低 | §10.1 写「最新日志（8 行）」，Demo v1.0 只渲染 5 条 | Demo 改为 8 条（与 PRD 一致），并保留无日志空态 |
| F-08 | 中 | v1.0 §13.4 仅声明 Chrome headless 自检，但 TC-20 要求 Chrome/Edge/Firefox/Safari 全通过，存在过度声明 | 收紧 TC-20 为 Chrome/Edge 主要验收，Firefox/Safari 列加分走查；§13.4 如实说明验证范围 |
| F-09 | 中 | 用户新增需求「PC 摄像头监控 + 安卓/PC 接入 PC 摄像头远程监控」在 PRD 与 Demo 中均缺失 | 新增 §5.7 对外契约、§6.6 异常处理、§7.2 PCM-FR-18~22、§10 UI、§11 NFR、§12 TC-21~30、附录 A 映射；Demo 新增「PC 摄像头」视图与第 5 台设备卡 |
| F-10 | 低 | 设备容量口径「最多 5 台」未说明本机 PC 摄像头是否占名额与是否占并发探测 | §7.1 PCM-FR-10 明确：含本机 PC 摄像头共 5 台；本机走本机通道不占 4 台远端并发探测名额 |
| F-11 | 低 | 「PC 端不采集画面内容」的旧表述与 PC 摄像头采集冲突 | §6.3 改为「监控数值样本不采集画面内容；PC 摄像头画面仅本机内存处理，不落盘、不上传」 |
| F-12 | 低 | PC 摄像头节点与远端观看端双向权限边界（暂停恢复、遮罩、配对码）未定义，易出现远程越权 | §5.7.1/§5.7.3 定义远程与本机权限矩阵，并写入 NFR-PCM-S7~S10 与 TC-27~30 |

**评审结论**：v1.0 的连接监控主线（状态机、阈值、退避、日志、Demo 交互）整体自洽、可实施；主要问题集中在接口事实漂移（F-01~F-04）、文档边界冲突（F-05/F-11）与新增 PC 摄像头需求缺口（F-09/F-12）。v1.1 已全部在 PRD 与 Demo 中处置；其中 F-03 属既有 Console 代码缺陷，需在实施阶段先行修复，不在本次文档任务中改代码。

### v1.2 二次全面评审核对记录（对照仓库代码逐条修正）

> 评审范围：v1.1 PRD 与 Demo，对照 Android `DeviceServer.kt`、`PairingStore.kt`、`CryptoBox.kt`、`PairingQr.kt`、`ScanPairActivity.kt`、`TlsTrust.kt`、`LanFrameHub.kt`、`LanServerHost.kt` 与 Console `real_device.rs`、`stream.rs`、`cert_pin.rs`、`discovery.rs`、`crossStatus.ts`、`reconnectStore.ts`、`streamStore.ts`。核心问题是 v1.1 新增的「PC 摄像头节点零改动接入安卓/PC 观看端」契约与安卓既有实现存在多处硬冲突。

| 编号 | 级别 | 发现（证据） | 处置（v1.2） |
| --- | --- | --- | --- |
| F-13 | 高 | Console 全部请求走 `curl --insecure`（`real_device.rs`），`cert_pin.rs` 仅对前端 expected/observed 字符串比对（`certificateStore.ts`），无真实 TLS 校验；v1.1 §6.3/NFR-PCM-S2/TC-03 声称「强制 pin、指纹变化即停且不发令牌」不成立（令牌已随请求发出） | §6.3/NFR-PCM-S2/TC-03 如实写明现状，要求发令牌前完成真实证书 pin（`--pinnedpubkey` 或 Rust TLS），列为实施前置项 |
| F-14 | 高 | 指纹体系混淆：PRD 把 mDNS TXT `fp` 与 `/api/info.id` 写成「证书指纹」；实际 Android 广播的是配对身份公钥指纹（`LanServerHost`→`pairing.fingerprint()`→`CryptoBox.fingerprint`），扫码强校验 `payload.fp == info.id`（`ScanPairActivity.kt`），与 `tlsFingerprint` 独立 | §1.4 新增三条术语（配对身份指纹 / TLS 证书指纹 / 客户端公钥指纹）；§5.7.1/§5.7.2/§10/§12 全面区分 |
| F-15 | 高 | 未要求 PC 节点生成 secp256r1 身份密钥对，未定义 `publicKey` 编码、`serverPublicKey`、响应 `fingerprint`（实为客户端公钥指纹）与 `expiresAt` 语义 | §5.7.1「配对身份」「配对处理」「令牌」行明确；`expiresAt=0` 永不过期 |
| F-16 | 高 | 未定义 `recoveryCode`：安卓配对失败会自动带 `recoveryCode=<同码>` 重试一次（`ScanPairActivity.kt`），而 Android 服务端命中即 `revokeAll()`；照搬会清空本机全部授权 | §5.7.1「恢复码 / 邀请 / Guest」：一律 403 `invalid_recovery` 且不清空授权；`invite` → 403 `invalid_invite`；Guest 仅 P1（§3.1 注） |
| F-17 | 高 | 遮罩语义与安卓不一致且留作未定：安卓 `masked` = 区域涂黑仍推流、`/api/snapshot` 永不因遮罩 409（`LanFrameHub.kt`）；v1.1 要求停止采集 + snapshot 409 + live 409/黑帧二选一未决 | 统一为「整幅涂黑不断流」：§5.3.1/§5.7.2/§5.7.3/§6.6/TC-28/PCM-FR-18/21/Demo 全部对齐 |
| F-18 | 高 | 变焦越界自相矛盾且与安卓相反：Android 越界直接 400 `zoom_out_of_range`、成功返回 `{"ok":true,"camera":{…}}`；v1.1 要求 clamp + 回写 `{"ok":true,"zoom":x}` + `E_CAM_ZOOM_CLAMPED`，§5.1 又列 `zoom_out_of_range` | 统一为拒绝：400 `zoom_out_of_range`/`bad_zoom`，不收敛；删除 `E_CAM_ZOOM_CLAMPED`，新增 `E_CAM_ZOOM_REJECTED`；§5.1/§5.3.1/§5.7.2/PCM-FR-21/TC-27/Demo 同步 |
| F-19 | 高 | 端口未持久化：节点每次启动取首个空闲端口，而安卓 TLS pin 与 Console 记录均按 `host:port` 索引（`TlsTrust.kt`、`real_device.rs`），端口一变已配对观看端即失效 | §5.7.1「端口」：持久化并优先复用，被占用才顺延并提示；§11.3/PCM-FR-19/TC-30 同步 |
| F-20 | 高 | 缺扫码链路：安卓 `quietsentry://pair?host=&port=&code=&fp=` 四参数缺一不可（`PairingQr.kt`），先按 `port` 调 `/api/info` 校验 `fp`，再用 `info.tlsPort` 注册 pin；v1.1 只写「6 位码 + 地址」而 TC-25 却要求扫描 | §5.7.1 新增「扫码二维码」行；§5.5 `qrPayload`；§10.1/§10.3/PCM-FR-19/20/TC-25/Demo 补二维码与扫码步骤 |
| F-21 | 中 | 401/403 一律归 `auth_expired`（§6.1 沿用 `classifyDisconnect`），403 `owner_required`/`limit_reached`/`invalid_recovery` 会被当成令牌失效并停止重连 | §6.1 拆分：仅 401 → `auth_expired`，新增 403/409/429 处理表；新增 `E_AUTH_DENIED`；NFR-PCM-S5/TC-09b/TC-27 |
| F-22 | 中 | 配对冷却缺错误码与文案（Android 无冷却机制，失败不消耗码） | 定义 403 `pair_locked` + `retryAfterSec`；新增 `E_CAM_PAIR_LOCKED`/`E_CAM_PAIR_REJECTED`；§5.6/§5.7.1/§6.6/TC-32 |
| F-23 | 中 | 接口细节残留：`/api/revoke` 的 `all`/`token`/`fingerprint` 与 `missing_target`；`/api/pause` 409/503；`switch|zoom` 409 `not_running`/400 `bad_json`；未采集/暂停/遮罩下 zoom、switch、pause 行为未定义 | §5.1/§5.7.2 补齐错误码与未采集语义（409 `not_running`；已暂停 pause 幂等 200） |
| F-24 | 中 | 令牌哈希存储与按令牌撤销冲突（`/api/leave`、`revoke{token}` 以令牌原文定位） | §5.7.1「令牌」：来令牌求 SHA-256 哈希定位、常量时间比对、按客户端公钥指纹索引 |
| F-25 | 中 | 未声明 PC 节点不复制安卓的 Basic 集成通道（集成开启时 `/api/live`、`/api/snapshot` 可无令牌 Basic） | §5.1「不提供的鉴权通道」、§5.7.2、§6.3、TC-34 |
| F-26 | 中 | `real_device.rs::DeviceStatus` 仅 18 字段，缺 `version`/`lastEventAt`/`camera`；§4.2 只登记了 `/api/camera` | §4.2 明确补齐三个字段并列为 PCM-FR-06/§6.2 前置；**v1.3 已实施（T09166，commit `ac10e57`）**：`DeviceStatus` 扩为 21 字段并新增 `real_device_camera` 命令，`info` 已配对走 pin 校验 |
| F-27 | 中 | 2 s 轮询的连接预算缺失（设备端每连接串行排队，T07198；`MAX_CLIENTS=32`） | §11.1 NFR-PCM-01 给出预算（2 次/秒短连接、约占 3%），新增 NFR-PCM-13 退让（回落 3 s 并标「已降频」）；§14 同步 |
| F-28 | 中 | 自发现回环未定义（本机会发现自己的节点，可能重复添加或自我配对） | §4.3 发现加自发现过滤；TC-26/TC-33 |
| F-29 | 低 | KPI 探测成功率口径不一致（PCM-FR-01 写「近 60 次成功数/60」，Demo 为全部设备 × 60 点汇总） | PCM-FR-01 统一为「近 60 个周期内全部设备探测点成功数/总点数」，与 Demo 一致 |
| F-30 | 低 | Demo 细节：`E_CAM_SNAPSHOT` 未登记；TC-27 要求的 `E_CAM_ZOOM_CLAMPED` Demo 未产生且 0.5/9.0 越界不可演示；时间压缩未声明 | §5.6 正式登记 `E_CAM_SNAPSHOT`；Demo 新增 0.5×/9.0× 入口与 `E_CAM_ZOOM_REJECTED`；§13.2 声明时间口径 |
| F-31 | 低 | 端口起点：Android 从 8081 起（避开 8080），PRD 写「8080 起按序取空闲」 | §5.7.1/§11.3/§11.4 改为「8080–8099 段、从 8081 起顺延」 |
| F-32 | 低 | 令牌有效期未定义 | §5.7.1：owner/member `expiresAt=0` 永不过期，仅持久化在本机，可撤销；邀请（P1）才带过期 |
| F-33 | 中 | F-03 既有代码缺陷（`stream.rs` 旧端点/错误 Content-Type、`streamStore.ts` 边界 `qs-frame`） | **本次已修复**：`stream.rs` 生成 `/api/live?quality={main|sub|auto}`、Content-Type `boundary=quietsentry-frame`；`streamStore.ts` `BOUNDARY="quietsentry-frame"`；TS 单测与类型检查通过，Rust 单测已更新（本机无 cargo，待 CI 复跑） |

### 内部评审定稿记录（T09027，2026-12-18）

Chrome 158.0.8127.109 与 Edge 159.0.4402.55 无头 CDP 走查通过：四视图切换、日志搜索/筛选/复制/详情弹窗、快捷键 `1/2/3/4/J/K/Esc//`、设备抽屉焦点归还、Toast 通知、“模拟断网 10 秒”完整呈现「在线·波动 → 重连中（退避）→ 离线 → 恢复并弹出错过事件摘要」；0 控制台错误、0 外部网络请求。Firefox/Safari 本机未安装（按 TC-20 为加分项，不阻塞）。评审无阻塞项，仅修复 Demo 头部注释 v1.1→v1.2 笔误。评审记录见 `docs/evidence/t09027/report-review-2026-12-18.md`。本 PRD 状态更新为**内部评审定稿 v1.2**。

**v1.2 结论**：连接监控主线与 Demo 保持可用；PC 摄像头节点的对外契约已与 Android 既有客户端的指纹、配对、遮罩、变焦、端口与扫码实现逐条对齐，可作为 PCM-FR-18~22 的实施依据。F-13（真实证书 pin）、F-26（`DeviceStatus` 补字段）与 F-21（401/403 分类）属既有 Console 代码修复，已列为实施前置项，本文档不改动其代码。

### v1.3 实现状态对齐记录（2026-12-18，T09169）

> 对照仓库实际文件（`console/src-tauri/src/{connection_monitor,pc_camera,pc_camera_server,notifications,real_device}.rs`、`console/src/monitor/*`、`console/src/{pcMonitor,diagnostics,notifications}.ts`、`console/src/pages/*`）核对 v1.2 文档口径，消除「规划文件名与仓库实际不符」问题，并登记遗漏开发项闭环状态。

| 编号 | 级别 | 发现（证据） | 处置（v1.3） |
| --- | --- | --- | --- |
| F-34 | 中 | §4.1/§4.2 仍把 `connection_monitor.rs`/`pc_camera.rs`/`pc_camera_server.rs` 标为「新增规划」，且列出不存在的 `diagnostics.rs` 与 `connectionStore.ts`，与仓库已落地文件冲突 | §4.1 架构图与 §4.2 职责表改为实际文件与职责边界：Rust 运行时/IPC + TS 逻辑层 + React 页面三层；诊断改由 `console/src/diagnostics.ts` + `pcMonitor.ts` 实现；状态存储由 `pcMonitor.ts`/`monitor/*` + `App.tsx` 承载 |
| F-35 | 低 | PCM-FR-05 日志类别筛选未包含 `CAMERA`，与 PCM-FR-22「日志中心新增 CAMERA 类别」不一致 | PCM-FR-05 类别枚举补充「摄像头 CAMERA」并与 PCM-FR-22 对齐 |
| F-36 | 中 | 代码审计发现 T09161~T09168 存在实现遗漏（Rust 运行时、页面视图、原生采集、节点服务、PC 页面、21 字段融合、诊断/通知/漏收补偿、NFR 接线） | 新建 MTask 待办 T09161~T09169 并按序闭环，详见附录 C；T09164~T09168 已实施并提交 |
| F-37 | 中 | NFR 纯逻辑模块此前仅在单测中调用，无运行期证据 | T09168 通过 `monitor/runtimeBridge.ts` 与页面/启动链路接线，并归档 `docs/evidence/T09168/report-T09168.md`；真机/长稳项登记环境缺口 |
| F-38 | 低 | `docs/README.md` 仍描述 v1.2 且缺少 T09168 证据入口 | 同步 README 版本描述与证据索引 |

## 附录 C：代码实现核对与遗漏开发清单（T09161~T09169）

> 来源：v1.2 与仓库 `3a1b7e4` 核对后形成的遗漏开发单，均在 QuietSentry 二期项目内跟踪。状态截至 2026-12-18。

| 待办 | 标题 | 范围 | 状态 |
| --- | --- | --- | --- |
| T09161 | [PRD-16] 实现 Rust 连接监控运行时并接线现有 monitor 逻辑模块 | `connection_monitor.rs` 运行时、IPC 命令与前端 monitor 逻辑接线 | 已完成（`done + verified`） |
| T09162 | [PRD-16] 落地总览、连接监控、日志中心视图与设备详情抽屉 | 四视图/抽屉、KPI、曲线、日志筛选与脱敏复制 | 已完成（`done + verified`） |
| T09163 | [PRD-16] 实现本机 PC 摄像头原生采集模块 pc_camera.rs | 枚举/打开/取帧/JPEG/变焦/遮罩/暂停与推帧事件 | 已完成（`done + verified`） |
| T09164 | [PRD-16] 实现 PC 摄像头节点服务 pc_camera_server.rs 与配对/API | HTTP/HTTPS 节点、mDNS、身份/TLS 指纹、配对码/授权、观看名额与控制 API | 已完成（`done + verified`） |
| T09165 | [PRD-16] 实现 PC 摄像头页面 UI 与远程接入控制 | 本机预览、设备选择、节点启停、配对码/二维码、观看端列表、CAMERA 日志 | 已完成（`done + verified`） |
| T09166 | [PRD-16] 补齐 DeviceStatus F-26 字段与 PC 摄像头设备融合 | 21 字段、`camera` 命令/字段、本机 PC 摄像头作为第 5 台设备卡片 | 已完成（`done + verified`） |
| T09167 | [PRD-16] 接入诊断包、系统通知与漏收事件汇总 | 诊断导出接线与节点摘要、免打扰/冷却/失败降级、重连按 since 拉取漏收事件、敏感信息清理 | 已完成（`done + verified`） |
| T09168 | [PRD-16] 完成 NFR 模块接线与性能安全验收 | 9 个 NFR 模块运行期接线、IPC/权限核对、验证报告与缺口登记 | 已完成（`done + verified`，真机/长稳缺口已登记） |
| T09169 | [PRD-16] 同步修订 PRD 架构口径与日志类别（v1.3） | PRD 架构/日志类别/F-26/附录 C 与 README 同步 | 本单交付（文档修订） |

### 后续实施/环境缺口（仅登记，不伪造实测）

- 24h soak（NFR-PCM-05）、冷启动 30 次 P95（NFR-PCM-03）、4 设备 30 分钟资源采样（NFR-PCM-04）需在空载宿主与模拟/真机设备上补测；
- 真机摄像头 50 次连续启停（NFR-PCM-11）、安卓/PC 远程观看首帧 P95 与 5 路并发（NFR-PCM-10）、USB/权限/休眠故障注入（NFR-PCM-12）需真机环境；
- 详见 `docs/evidence/T09168/report-T09168.md`。

### v1.4 实现状态补充记录（2026-12-24，T09028 真机联调）

| 编号 | 发现（证据） | 处置（v1.4） |
| --- | --- | --- |
| D-01 | 安卓 /api/info.tlsFingerprint 为 8 字节 SPKI 短指纹，Console 配对要求 64 hex（
ormalize_pin_fingerprint 拒绝） | eal_device.rs pair_impl 增加真实 TLS 握手证书 SPKI 指纹补全（esolve_full_pin），前缀核对一致后以全量指纹落库；新增 4 单测 |
| D-02 | pply_pin 仅 --pinnedpubkey 时 Windows schannel 对自签证书报 SEC_E_UNTRUSTED_ROOT | 改为 --insecure + --pinnedpubkey（CA 链校验关闭、信任由 pin 承担） |
| V-01 | 真机联调实测：在线波动（jitter）、退避 0.5/1/2/4/8 s 封顶、满 10 次转 30 s 低频、连续 5 次失败 offline、恢复后 30 s 内自动 online（离线 62 s） | 见 docs/evidence/t09028/report-real-2026-12-24.md 与 data/ 快照；设备侧 paused/masked/heat_stop/throttled/low_battery_stop/time_limit、auth_expired、E_FINGERPRINT_MISMATCH 注入、休眠、心跳 60/180 s、事件增量、通知冷却、诊断包脱敏、三端 Demo 一致性仍未实测 |
