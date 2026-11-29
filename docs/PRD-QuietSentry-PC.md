# QuietSentry Console PC 端产品需求文档

| 项目 | 内容 |
| --- | --- |
| 产品名 | QuietSentry Console |
| 文档版本 | PC v1.0 |
| 日期 | 2026-11-28 |
| 产品形态 | Windows 监控工作台 |
| 首发平台 | Windows 10/11 x64 |
| 权威范围来源 | T06667：严格补交 PC 端 PRD/DEMO |
| 技术栈 | Tauri 2 + React + TypeScript + Rust core + WebView2 |
| 文档状态 | PC 范围冻结；本文不代表应用已经实现 |

## 0 一页结论

QuietSentry Console 是运行在 Windows 电脑上的本地监控工作台，通过局域网发现、配对并观看 Android 摄像头端。它不承担摄像头采集，不要求注册产品账号，不提供云中继或订阅服务。产品坚持无产品账号、无云中继、无订阅。

P0 必须完成：设备发现与配对、四路同屏、事件时间线、快照、事件回看、Owner 暂停采集、本地缓存与导出、托盘常驻、应用运行期间的本地 Windows 通知、签名安装与升级。

P0 实时观看使用 Android 现有 HTTPS + MJPEG 接口。H.264/RTSP/ONVIF 媒体网关、对讲和音频回放属于 P1，不作为首发验收前提。

“事件前 5 秒”由 Android 端持续 MP4 分片及上一分片引用保证，不由 PC 在事件发生后才开始编码。PC 断线期间不补回错过的视频，也不承诺补发离线通知。

应用退出或 Windows 睡眠后不提供云端推送。重新联网后，Console 可拉取设备仍保留的事件并生成“错过的事件”摘要。

## 1 背景、目标与边界

### 1.1 背景

原 QuietSentry PRD 描述的是 Android 9+ 单 App 双角色产品，而 T06661 要求的是 PC 端应用、桌面技术选型和 Windows 交付。两者不能互相替代。T06667 已裁决严格补交 PC 端交付物。

本文件因此只定义 PC Console。现有 Android PRD、Android App 与摄像头端服务继续作为设备侧能力基线。

### 1.2 产品目标

1. 让用户在 Windows 桌面上集中查看已授权的 Android 摄像头。
2. 在本地局域网内完成接入，不依赖产品服务器。
3. 让事件、快照和录像可定位、可导出、可审计。
4. 明确断网、权限、证书、配额和升级失败时的用户可理解行为。
5. 将渲染层与设备凭据、文件系统和网络访问隔离。

### 1.3 非目标

P0 不做以下能力：

- 产品账号、登录、云同步、云中继、订阅和付费服务。
- Android 摄像头采集、端侧 AI 检测或手机端 UI 改造。
- Console 退出后或电脑睡眠后的可靠云端推送。
- 跨广域网的设备发现与自动穿透。
- 无加密的默认控制通道。
- 浏览器直接访问设备令牌、设备证书或本地文件。
- macOS、Linux、iOS、Android Console 或 Web Console。
- 人脸识别、行为识别、车牌识别等 AI 分析。

### 1.4 成功标准

在约定的参考硬件与局域网上，用户无需产品账号即可完成首次配对；四路画面可稳定同屏；事件可回看；Owner 可暂停采集；任何敏感操作均有结果反馈；离线、满额、证书变化和权限不足均有明确状态，不静默失败。

## 2 调研基线与产品取舍

### 2.1 可核实竞品事实

| 项目 | 已核实事实 | 对 Console 的意义 |
| --- | --- | --- |
| Frigate | 本地 NVR，面向 IP 摄像头；README 列出 OpenCV + TensorFlow 本地检测、MQTT、RTSP 重推、WebRTC/MSE 观看与 24/7 录制；MIT License | 验证本地 NVR 与协议接入路线，但 Console P0 不复制完整 NVR |
| ZoneMinder | Linux 上运行的完整监控方案，支持采集、分析、录制、监控及多种视频输入 | 证明服务器型产品价值，但不符合 Windows 轻量工作台定位 |
| motionEye | motion 守护程序的 Web 前端，采用 Python/motion 部署与浏览器访问模型 | 参考 Web 监控界面，不采用其服务端部署模型 |
| Shinobi | 当前 GitHub README 仅说明项目已迁移至 GitLab | 不引用旧 GitHub 仓库中的摄像头数量等宣传语作为当前能力证据 |

本文件不填写未经来源确认的价格、免费额度或商业条款。后续如需商业采购比较，必须单独记录来源、日期、地区和套餐条件。

### 2.2 产品取舍

Console 选择“已有 Android 摄像头端的 Windows 观看与控制台”，而不是另建一套 NVR：

- 复用 Android 端的相机、检测、录制和事件索引。
- PC 专注多设备观看、检索、导出和桌面常驻体验。
- P0 使用现有局域网协议，降低首发集成风险。
- P1 再开放 RTSP/ONVIF，避免把协议兼容变成 P0 阻塞项。

## 3 用户、角色与容量

### 3.1 目标用户

- 家庭或小型场所的 Android 摄像头 Owner。
- 已获授权的家庭成员或同事。
- 需要短期只读查看的 Guest。

### 3.2 角色定义

| 角色 | 说明 |
| --- | --- |
| Owner | 设备所有者；可配对、移除设备、管理授权、暂停采集 |
| Member | 已授权成员；可观看、检索事件、保存快照及执行明确授予的控制 |
| Guest | 只读、限时授权；不可管理设备或控制采集 |

### 3.3 P0 权限矩阵

| 操作 | Owner | Member | Guest |
| --- | --- | --- | --- |
| 查看实时画面 | 是 | 是 | 是 |
| 查看事件时间线 | 是 | 是 | 是 |
| 保存快照 | 是 | 是 | 是 |
| 回看设备保留的事件片段 | 是 | 是 | 按授权策略 |
| 导出到 Windows | 是 | 是 | 否 |
| 暂停采集 | 是 | 否 | 否 |
| 恢复采集 | 否，必须在摄像头端本机确认 | 否 | 否 |
| 移除本机设备记录 | 是 | 是，仅移除本机 | 是，仅移除本机 |
| 撤销其他设备授权 | 是 | 否 | 否 |
| 邀请或变更角色 | 是 | 否 | 否 |
| 修改本机偏好 | 是 | 是 | 是 |

Guest 的事件回看策略必须由 Owner 在设备端授予；默认只允许实时画面与事件元数据。

### 3.4 容量口径

以下四个数字独立计数，不得互相替代：

1. 每台 Windows Console 最多管理 5 台已授权 Android 设备。
2. 每台 Android 设备最多授权 5 个观看端身份。
3. 每台 Android 设备最多 5 路并发观看连接。
4. 每台 Windows Console 最多同时显示 4 路实时画面。

第 6 台设备、第 6 个授权身份或第 6 路并发连接必须收到明确拒绝。Console 第 5 路画面请求必须提示“本机最多四路同屏”，不得无限创建连接。

“5 人”不再作为产品口径；身份按设备授权记录计数，同一人使用两台电脑可能占用两个身份。

## 4 范围与需求映射

### 4.1 P0 范围

| PC 需求 | 优先级 | Android 原 PRD 对应项 | 交付说明 |
| --- | --- | --- | --- |
| PC-FR-01 首次启动与合法用途 | P0 | FR-01、FR-14 | Windows 隐私与合法用途确认 |
| PC-FR-02 设备发现 | P0 | FR-03、FR-15 | mDNS 与手动 IP 兜底 |
| PC-FR-03 配对与恢复 | P0 | FR-02、FR-12 | Owner/Member/Guest 授权 |
| PC-FR-04 四路实时观看 | P0 | FR-08 | HTTPS/MJPEG |
| PC-FR-05 事件时间线 | P0 | FR-07、FR-11 | 元数据、筛选、错过的摘要 |
| PC-FR-06 快照 | P0 | FR-08、FR-14 | 当前帧或最近缓存帧 |
| PC-FR-07 事件回看 | P0 | FR-11 | `/api/clip` 与上一分片 |
| PC-FR-08 Owner 暂停 | P0 | FR-14 | 仅 Owner；本机恢复 |
| PC-FR-09 缓存与导出 | P0 | FR-10、FR-11 | 应用数据目录与配额 |
| PC-FR-10 托盘与通知 | P0 | FR-09、FR-13、FR-17 | 仅应用运行期间 |
| PC-FR-11 设备与授权管理 | P0 | FR-03、FR-12 | 移除、撤销、邀请、审计 |
| PC-FR-12 设置、诊断与升级 | P0 | FR-17 | 签名安装包与 Updater |
| PC-FR-13 隐私状态 | P0 | FR-14 | 展示设备遮罩状态，不编辑区域 |
| PC-FR-14 跨端状态与错误 | P0 | FR-18 | 状态、错误码与恢复路径 |

### 4.2 P1 范围

| PC 需求 | 优先级 | 说明 |
| --- | --- | --- |
| PC-FR-15 RTSP/ONVIF 接入 | P1 | 通过 Rust 媒体网关接入 H.264；明文模式必须显式开启 |
| PC-FR-16 对讲 | P1 | 麦克风授权、按住说话、失败即停 |
| PC-FR-17 音频回放 | P1 | 仅事件片段确实包含音轨时开放 |
| PC-FR-18 VPN 兼容完善 | P1 | 指导用户使用 WireGuard/Tailscale 等自有通道，不内置账号 |

### 4.3 P2 范围

macOS、Linux、Web 观看端、多机位分组模板、用户自有存储备份与高级事件分析。P2 不进入本轮工期和验收承诺。

## 5 核心旅程

### 5.1 首次使用

1. 用户启动 Console，查看合法用途和本地数据说明。
2. Console 请求局域网发现权限；路由器禁用多播时可手动输入 IP。
3. 用户选择摄像头端，核对设备指纹。
4. 用户在 Android 端产生配对码；Console 用设备公钥完成配对。
5. Console 将令牌写入 Windows Credential Manager/DPAPI 保护存储。
6. 首个成功配对者成为 Owner，后续身份由设备端判定。

完成条件：设备卡片显示正确名称、在线状态、角色和安全模式；无需产品账号。

### 5.2 日常监控

1. 用户打开 Console 或从托盘恢复窗口。
2. Console 展示已授权设备，最多四路同屏。
3. 用户切换主/子码流、全屏、截图或打开某个事件。
4. Owner 可暂停采集；Member/Guest 看不到可用暂停操作。
5. Console 在运行期间接收本地事件并显示 Windows 通知。

### 5.3 恢复路径

| 场景 | 必需行为 |
| --- | --- |
| mDNS 不可用 | 自动给出“手动添加 IP”入口 |
| 配对码错误 | 显示剩余尝试限制与重新生成方式，不记录明文配对码 |
| 证书指纹变化 | 中止连接，要求用户重新核对，不自动信任 |
| 令牌被撤销 | 显示“授权已失效”，提供重新配对入口 |
| 设备离线 | 保留最后快照并标注拍摄时间，不伪装成实时画面 |
| 超过并发上限 | 显示服务端上限，不反复重试 |
| 缓存满 | 停止新缓存并告警，不删除受保护数据 |
| 应用睡眠或退出 | 停止轮询和媒体连接；恢复后拉取摘要 |

## 6 功能需求

### PC-FR-01 首次启动与合法用途确认（P0）

- 首次启动展示产品用途、隐私边界、本地存储位置和合法用途确认。
- 用户拒绝后不能配对或观看，但可查看说明并退出。
- 不默认开启遥测；P0 不发送可识别用户或设备内容的外部分析数据。

### PC-FR-02 设备发现（P0）

- 通过 mDNS 发现 Android 服务，并解析主机、HTTP/HTTPS 端口与设备标识。
- 支持手动输入 IP 和端口，覆盖多播被禁用、跨网段或模拟器环境。
- 发现结果去重；同一设备切换地址时保留既有授权记录。
- 未配对设备只显示公开信息，不展示事件、令牌或私密状态。

### PC-FR-03 配对、恢复与授权（P0）

- 支持 6 位配对码和 Android 端邀请令牌。
- 配对前展示并核对设备指纹；首个配对者为 Owner，之后由设备端分配 Member/Guest。
- 恢复码接管会清空旧授权，必须二次确认并明确提示影响。
- 恢复码、配对码和邀请令牌不得写入日志、崩溃报告或普通 SQLite。
- 设备离线时不能完成远程清空；再次上线后按服务端授权状态生效。

### PC-FR-04 四路实时观看（P0）

- 使用 Android `/api/live` 的 HTTPS + MJPEG 能力，默认子码流，可切换主码流。
- 支持 1、2、4 路布局；超过四路必须拒绝。
- 首帧优先使用 `/api/snapshot` 缓存帧，并明确标注“缓存画面”。
- 断流后自动重连，采用 1、2、4、8 秒退避，最长 30 秒；用户可手动立即重试。
- 不把 MJPEG 写成低延迟 H.264，也不承诺 WebView2 原生播放 RTSP。

### PC-FR-05 事件时间线（P0）

- 展示事件类型、发生时间、置信度、锁定状态和是否可回放。
- 支持按设备、类型、未读、锁定和时间范围筛选。
- Console 运行期间每 2 秒增量轮询；页面可见时可手动刷新。
- 同源事件按设备端 60 秒合并窗口展示，不重复通知。
- 断线期间只显示“未同步”，恢复后显示错过的摘要，不承诺逐条补发。

### PC-FR-06 快照（P0）

- 支持保存当前缓存帧或重新请求 `/api/snapshot`。
- 文件名包含设备名和时间，避免同名覆盖。
- 无画面时返回明确原因；不得用占位图冒充实时截图。
- 保存路径由用户选择或使用应用数据目录，Guest 只能查看，不能导出。

### PC-FR-07 事件回看（P0）

- 通过 `/api/events` 获取元数据，通过 `/api/clip?id=...&part=main|prev` 获取片段。
- 事件前 5 秒由设备端持续 MP4 分片和上一分片尾部拼接；首分片不足时如实提示。
- 当前 Android `DeviceHttp` 未暴露片段接口，但 `DeviceServer` 已提供 `/api/clip`；PC Rust core 可直接集成，不要求先修改 Android 观看端。
- 文件不可读时显示“片段不可用”，不得声称已修复损坏 MP4。

### PC-FR-08 Owner 暂停采集（P0）

- 只有 Owner 可调用暂停；Member/Guest 的界面和命令层都拒绝。
- 暂停是异步指令，必须轮询 `/api/status` 确认 `paused=true` 后才显示成功。
- 设备未运行时返回“当前未在采集”，不能伪造成功。
- Console 不提供远程恢复；恢复必须在 Android 摄像头端本机确认。
- 当前 Android 服务端允许 Owner/Member 调用 `/api/pause`。严格 P0 验收要求设备端增加 Owner 校验；在该依赖完成前，PC 不得把 Member 暂停宣称为已验证能力。

### PC-FR-09 本地缓存与导出（P0）

- SQLite 保存设备、事件索引、偏好、缓存清单和审计索引。
- MP4 与导出文件保存在 Windows 应用数据目录，不写入安装目录。
- 默认缓存配额 10 GB，可设置 1–50 GB。
- 用户可锁定事件；锁定事件和最近 24 小时缓存优先于普通缓存。
- 当锁定数据与最近 24 小时数据超过配额时，停止新缓存并显示“缓存已满”，不静默删除受保护数据。
- 删除普通缓存前展示将释放的空间和文件数量；删除后更新数据库索引。
- Console 缓存不是 Android 端 24 小时录像的替代品。

### PC-FR-10 托盘、通知与后台（P0）

- 关闭窗口默认最小化到托盘；托盘菜单提供打开、暂停通知和退出。
- 可选开机启动，默认关闭；开启与关闭必须可验证。
- 仅在 Console 进程运行且设备在线时显示本地 Windows 通知。
- Windows 通知权限被拒绝时，应用内事件中心仍完整工作。
- 开发环境通知可能显示 PowerShell 名称与图标；发布验收必须使用已安装应用。
- 退出或电脑睡眠后不承诺通知；恢复后展示摘要。
- 产品无云推送、FCM 或中继依赖。

### PC-FR-11 设备与授权管理（P0）

- Owner 可查看授权列表、生成限时邀请、撤销指定身份和移除设备。
- Member/Guest 只能移除本机授权；离线移除必须在下次连接时重试。
- 撤销后正在播放的媒体连接必须断开，事件轮询停止。
- 所有配对、撤销、暂停、导出和升级操作写入本地审计日志。
- 日志不记录令牌、配对码、恢复码、邀请原文或证书私钥。

### PC-FR-12 设置、诊断与升级（P0）

- 设置包括发现、缓存、通知、开机启动、媒体质量和日志导出。
- 诊断页显示应用版本、WebView2 版本、设备协议版本、最近错误码和连接状态。
- 支持导出脱敏诊断包；默认排除凭据和媒体文件。
- Windows 安装包必须 Authenticode 签名；Tauri Updater 签名不可关闭。
- 更新包通过 HTTPS 分发，校验签名与版本；失败保留旧版本并可重试。
- 更新安装前保存状态；Windows 更新安装会退出应用，必须提示用户。

### PC-FR-13 隐私状态（P0）

- 展示设备端 `masked` 状态，解释黑屏可能是隐私遮罩而非故障。
- P0 不提供遮罩区域编辑，也不在 Console 保存摄像头画面副本用于识别。
- 设备端隐私遮罩属于 Android 基线能力；PC 只展示状态，不替代设备端设置。

### PC-FR-14 跨端状态与错误（P0）

统一状态：`unknown`、`discovering`、`unpaired`、`online`、`offline`、`paused`、`masked`、`auth_expired`、`insecure`、`error`。

错误必须包含用户可执行动作，例如“重新配对”“检查局域网”“核对设备指纹”“释放缓存”。不得只显示“请求失败”。

### PC-FR-15 RTSP/ONVIF 接入（P1）

- 通过 Rust 媒体网关接入 H.264 RTSP 与 ONVIF 设备，不让 WebView2 直接播放 RTSP。
- 默认仅接受已验证的 HTTPS 控制面；明文 RTSP/ONVIF 必须由用户显式开启。
- 明文模式首次启用时提示仅限可信局域网，并在设备卡片持续显示风险标识。
- 精确 codec、profile、level 和容器支持必须通过目标 WebView2 实测；不支持时回退 MJPEG 或明确拒绝。
- P1 验收前不得把当前 Android 明文 RTP/TCP + Basic 描述为 RTSPS 或 SRTP。

### PC-FR-16 双向语音（P1）

- 使用麦克风前请求系统权限；拒绝权限时保留观看功能。
- 采用按住说话，松开即停止；上行失败时立即停止本地采集。
- 音频格式与 Android `/api/talk` 约定一致：16 kHz、16 bit、单声道 PCM，每 0.5 秒一块。
- Guest 不可用；Member 是否可用由 Owner 明确授权。
- 断网或设备拒绝时显示原因，不继续上传造成延迟累积。

### PC-FR-17 音频回放（P1）

- 只有事件片段确实包含音轨时显示音频控制。
- 默认静音；用户主动开启后记录本机偏好，不改变设备授权。
- 无音轨、文件损坏或浏览器不支持时显示明确状态，不伪造声音。
- 音频回放不扩大事件访问权限，沿用 PC-FR-07 的授权校验。

### PC-FR-18 VPN 兼容完善（P1）

- 支持用户在已有 WireGuard、Tailscale 等可信通道内手动添加设备地址。
- 不内置 VPN 账号，不自动修改系统路由、防火墙或 VPN 配置。
- 证书指纹 pin 在 VPN 场景继续有效，不因地址变化而跳过核对。
- 跨网段发现失败时提供手动地址入口，并区分“设备离线”与“路由不可达”。

## 7 共享规则

### 7.1 安全矩阵

| 通道 | P0 策略 | 禁止行为 |
| --- | --- | --- |
| Android 控制 API | HTTPS + 证书指纹 pin | 在 HTTPS 不可用时自动发送令牌 |
| HTTP 兼容模式 | 仅公开发现信息；不发送令牌 | 使用 HTTP 传输配对令牌、事件或控制命令 |
| MJPEG 实时流 | HTTPS + pin，链路断开即停 | 证书变化后继续播放 |
| RTSP/ONVIF | P1；默认关闭，明文模式需显式确认 | 默认开启明文媒体端口 |
| Tauri 前端到 Rust | typed commands/events + capability allowlist | 渲染层直接读取文件或凭据 |
| Windows 本地存储 | Credential Manager/DPAPI 保护令牌；应用目录 ACL 隔离媒体 | 将令牌写入明文 JSON、日志或 localStorage |
| 更新 | HTTPS + 强制签名校验 | 关闭 Updater 签名或降级到 HTTP |

HTTP-only Android 设备仍可被发现，但 Console 必须标记为“不安全，不能配对”，除非后续产品明确开放无令牌兼容模式。

### 7.2 事件与时间

- 事件时间以 Android `serverTime` 和事件 `occurredAt` 为基准。
- Console 记录本地接收时间，但不覆盖设备发生时间。
- 时钟偏差超过 5 秒时显示提示，不自动修改设备时间。
- 所有时间在界面使用本地时区，在诊断和审计中保留 ISO 8601 偏移。

### 7.3 通知边界

通知是“应用运行期间的本地提醒”，不是可靠消息投递。设备离线、Console 退出、系统睡眠、通知权限关闭或免打扰开启时，不承诺即时提醒。恢复后以摘要说明错过的数量。

### 7.4 5 秒前片边界

Android 在值守期间持续写入 MP4 分片；事件offset不足 5 秒时引用上一分片。Console 只负责请求和拼接播放，不在事件后才启动编码。设备停止采集、首分片、文件损坏或上一片被清理时，前片可以不足，但必须明确提示。

## 8 Windows 技术架构

### 8.1 选型

- Tauri 2：Windows 桌面壳、权限边界、托盘、更新与安装。
- React + TypeScript：界面和状态管理。
- Rust core：设备协议、凭据、数据库、文件、媒体、审计和错误模型。
- WebView2：渲染层；默认使用系统运行时。
- SQLite：本地结构化数据。
- 不引入 Electron。

### 8.2 分层

```text
React 渲染层
  │ typed commands / events
  ▼
Rust core
  ├─ DeviceService：mDNS、HTTPS、配对、状态、事件
  ├─ MediaService：MJPEG、快照、片段、P1 媒体网关
  ├─ StorageService：SQLite、缓存、导出、配额
  ├─ CredentialService：Credential Manager / DPAPI
  ├─ AuditService：脱敏审计与诊断
  └─ ShellService：托盘、通知、开机启动、升级
  │
  ▼
Android 摄像头端 / P1 RTSP 设备
```

### 8.3 IPC 约束

- commands 用于请求/响应；events 用于状态和事件失效等小型异步通知。
- 所有 DTO 使用 TypeScript schema 与 Rust serde 类型双向校验。
- 命令参数和返回值必须可序列化；错误使用稳定错误码，不返回调用栈给界面。
- React 卸载事件监听时调用 `unlisten`，并等待监听 Promise 完成后解绑。
- 大文件不使用普通 JSON command 返回；使用流式响应、Tauri Channel 或 scoped local asset，具体媒体传输由 MediaService 封装，渲染层不接触设备地址和凭据。
- capability allowlist 按功能最小授权；默认拒绝 shell、任意文件和任意网络命令。

### 8.4 媒体策略

P0：

- MJPEG over HTTPS，默认子码流。
- Rust core 负责证书 pin、鉴权、重连和帧时间戳。
- WebCodecs 不是 P0 实时观看的必要条件。

P1：

- RTSP H.264 由 Rust 媒体网关解复用；WebView2 不直接播放 RTSP。
- 可走 WebCodecs 解码，或 FFmpeg 解复用/转封装；实现前必须验证目标 WebView2 的精确 codec 支持。
- WebCodecs 只负责编码/解码，不提供 MP4 demux/mux；容器处理必须由独立组件完成。
- MJPEG 保留为兼容兜底。

### 8.5 数据模型

| 表 | 关键字段 |
| --- | --- |
| devices | id、name、host、ports、fingerprint、role、last_seen、security_mode |
| credentials_ref | device_id、credential_key，不存明文令牌 |
| events | device_id、remote_id、type、occurred_at、received_at、locked、cache_state |
| cache_items | event_id、path、size、protected、expires_at |
| preferences | key、value、schema_version |
| audit_log | time、actor、device_id、action、result、error_code |

### 8.6 安装与升级

- 首发 Windows 10/11 x64；Windows 7、32 位和 ARM64 不在支持矩阵。
- 采用用户级安装，默认不要求管理员权限。
- WebView2 使用系统运行时；缺失时由安装包引导安装。
- 发布 x64 签名安装包和 Updater 签名产物。
- 所有版本沿用同一代码签名证书身份；新签名版本仍可能触发 SmartScreen 提示，不能承诺“零警告”。

## 9 Android 设备接入与实现事实

### 9.1 当前可复用能力

| 能力 | 源码事实 | PC 用法 |
| --- | --- | --- |
| mDNS | `LanDiscovery.kt` 使用 Android NsdManager 注册与解析服务 | PC 发现 Android 服务 |
| 公开设备信息 | `DeviceServer.kt:220-240` 的 `/api/info` | 展示名称、端口、TLS 指纹、版本 |
| 配对 | `DeviceServer.kt:243-279` 支持配对码、恢复码和邀请 | PC 配对与授权 |
| 状态 | `DeviceHttp.kt:96-115` 读取 battery、paused、masked、watching 等 | 状态卡片与确认 |
| 事件 | `DeviceServer.kt:319-347` 提供类型、时间、片段可用性 | 时间线与筛选 |
| 片段 | `DeviceServer.kt:359-371` 提供 main/prev 片段 | 事件回放与 5 秒前片 |
| 快照 | `DeviceServer.kt:379-391` 提供当前或最近缓存帧 | 首帧兜底与截图 |
| 实时流 | `DeviceServer.kt:399-425` 提供 MJPEG 与并发限制 | P0 四路观看 |
| 远程暂停 | `DeviceServer.kt:555-565` 提供 `/api/pause` | Owner 暂停，需补服务端角色校验 |
| 本地审计 | Android `AuditLog` 记录配对、撤销、暂停等 | PC 同时保留本机审计 |

### 9.2 当前差异与依赖

1. Android HTTP 始终启动，HTTPS 不可用时降级 HTTP-only；PC P0 不得在 HTTP-only 状态发送令牌。
2. Android 当前 `/api/pause` 允许 Owner/Member；PC 权威策略仅允许 Owner，设备端必须增加角色校验。
3. Android 当前 RTSP 为明文 RTP/TCP + Basic；只能作为 P1 显式明文兼容入口，不描述为 RTSPS。
4. Android 当前损坏 MP4 仅重命名为 `orphan_` 隔离，不修复 moov；PC 必须如实显示不可用。
5. Android 当前离线事件只计数并生成本机摘要，不是跨设备补传；PC 不承诺补回全部通知。
6. Android 停止采集后自动导出相册并删除私有原件；PC 不得沿用旧 PRD“总是手动导出”的设备侧描述。
7. Android 端持续分片可提供事件前片；PC 缓存不是前片生成源。

## 10 UI / UX 要求

### 10.1 信息架构

- 监控：设备网格、状态、布局、截图、全屏。
- 事件：筛选、时间线、详情、回放、锁定、导出。
- 设备：添加、配对、授权、移除、诊断。
- 设置：通用、通知、存储、安全、更新。
- 审计：筛选与导出脱敏日志。

### 10.2 关键状态

- 实时画面：显示码流、分辨率、最后帧时间和延迟状态。
- 缓存帧：明显水印“缓存画面”与拍摄时间。
- 离线：保留最后快照，但不显示“在线”。
- 不安全：显示证书或 HTTP 风险，不提供继续按钮代替核对。
- 满额：显示锁定数据占用和可释放普通缓存，不使用覆盖成功提示。

### 10.3 桌面与无障碍

- 支持键盘导航、可见焦点、Esc 关闭弹窗和托盘恢复。
- 图标按钮必须有可访问名称；动态状态使用 ARIA live 或等价原生通知。
- 颜色不是唯一状态信号，同时提供文字和图标。
- 支持 100%–200% 显示缩放；窄窗口下布局可滚动，不出现页面级横向溢出。
- 触控目标至少 44×44 CSS 像素。
- 尊重 `prefers-reduced-motion`，关闭非必要动画。

## 11 非功能要求与验收指标

### 11.1 验收参考环境

- PC：Windows 11 22H2 x64，8 代 Intel Core i5 或 Ryzen 5，16 GB RAM，1080p 显示器，千兆有线网卡。
- 备用 PC：Windows 10 22H2 x64，8 GB RAM，Wi-Fi 5。
- Android：运行当前 QuietSentry 摄像头端，1080p 主码流与 640×480 子码流，设备存储至少 2 GB 可用。
- 网络：同一 /24 局域网，RTT ≤ 5 ms，30 分钟测试期间无丢包。
- WebView2：验收时系统当前稳定版。
- 每个性能指标先预热一次，再记录规定次数；结果同时给出 P50/P95、最大值和失败样本。

### 11.2 指标

| 编号 | 指标 | 验收阈值 |
| --- | --- | --- |
| NFR-01 | 冷启动到可交互 | 30 次 P95 ≤ 2.0 s，最大 ≤ 3.0 s |
| NFR-02 | mDNS 发现已广播设备 | 20 次 P95 ≤ 3.0 s；失败时必须提供手动入口 |
| NFR-03 | 有效配对码首次配对成功率 | 100 次有效尝试 ≥ 95%，失败必须有错误分类 |
| NFR-04 | 已配对设备首帧 | 每设备 30 次 P95 ≤ 2.0 s，缓存帧单独计数 |
| NFR-05 | 四路同屏直播延迟 | 30 分钟 P95 ≤ 1.5 s，无单次超过 3.0 s 的未恢复卡顿 |
| NFR-06 | 四路同屏资源 | 30 分钟平均 CPU ≤ 15%，工作集 ≤ 600 MB |
| NFR-07 | 增量事件可见 | 设备产生事件到 Console 时间线可见 P95 ≤ 2.0 s |
| NFR-08 | 暂停确认 | 指令发出到状态确认 P95 ≤ 3.0 s；未确认不得显示成功 |
| NFR-09 | 本地交互反馈 | 按钮点击到 loading/disabled/错误反馈 P95 ≤ 100 ms |
| NFR-10 | 配额保护 | 构造满额样本后受保护文件 0 删除，新缓存 0 写入 |
| NFR-11 | 凭据泄露扫描 | SQLite、日志、诊断包、localStorage 中 0 明文令牌/配对码 |
| NFR-12 | 稳定性 | 100 次连续 2 小时监控会话 0 崩溃、0 未关闭媒体连接 |
| NFR-13 | 安装升级 | 全新安装、升级、降级拒绝、断网更新失败均不损坏旧版本与数据库 |
| NFR-14 | 无障碍 | 所有交互元素键盘可达；动态状态有非颜色提示；触控目标 ≥ 44×44 |
| NFR-15 | 最小权限 | 默认 capabilities 不含任意 shell、任意文件系统或设备凭据读取 |

### 11.3 测试数据要求

- 每个性能报告必须记录设备数量、布局、码流、网络、应用版本和样本量。
- 失败样本不得从统计中静默删除；重跑必须保留原因和轮次。
- 断网、证书变化、授权撤销、缓存满和权限拒绝分别构造，不用正常路径代替。
- 所有测试使用隔离用户数据目录，不修改真实用户凭据或生产数据库。

## 12 路线图

### P0：Windows 本地监控工作台

设备发现与配对、四路 MJPEG、事件时间线、快照、片段回看、Owner 暂停、缓存导出、托盘通知、授权管理、诊断和签名升级。

P0 退出条件：第 13 章全部通过，设备端 Owner 暂停校验依赖完成，Android 基线文件未被 PC 交付覆盖。

### P1：协议与交互扩展

RTSP/ONVIF、Rust 媒体网关、WebCodecs/FFmpeg 验证、对讲、音频回放、VPN 兼容完善。

P1 退出条件：明文模式风险确认、媒体兼容矩阵、麦克风权限和失败路径通过测试。

### P2：平台与生态

macOS、Linux、Web 观看端、分组模板、用户自有备份和高级分析。

## 13 验收计划

### 13.1 文档验收

- P0 每条 PC-FR 均有需求说明、异常处理、权限和验收映射。
- 角色、设备数、并发数和四路布局数字无冲突。
- 通知、5 秒前片、HTTP/TLS、缓存配额和远程恢复均有唯一口径。
- 文档无未定义占位符或模糊阈值；指标包含样本、参考环境和统计口径。
- Android 基线与本 PC PRD 分开存在，内容不互相覆盖。

### 13.2 功能验收

1. 全新 Windows 10 与 Windows 11 完成安装、首次启动和配对。
2. 配对 Owner、Member、Guest，逐项验证权限矩阵。
3. 四路同屏、主子码流、断流重连、并发拒绝和缓存帧标识。
4. 事件筛选、快照、main/prev 回放、前片不足和文件损坏。
5. Owner 暂停、Member 拒绝、设备本机恢复。
6. mDNS 失败手动添加、证书变化、令牌撤销、设备离线。
7. 缓存满、保护数据、删除普通缓存、导出和诊断脱敏。
8. 托盘、开机启动、Windows 通知权限拒绝、睡眠恢复摘要。
9. 签名安装、更新成功、断网失败、旧版本保留和数据库兼容。

### 13.3 安全验收

- 静态检查 capabilities、CSP、命令清单和存储访问。
- 动态检查 HTTP-only 设备不发送令牌。
- 检查日志、SQLite、诊断包和前端存储中的敏感值。
- 验证证书指纹变化、令牌撤销和过期邀请均中止访问。
- 验证 Updater 无法加载未签名或 HTTP 更新包。

### 13.4 交付物

- `PRD-QuietSentry-PC.md`：权威需求。
- `PRD-QuietSentry-PC.html`：单文件 PC DEMO。
- PRD/DEMO 一致性检查记录。
- 验收报告与未通过项；未实测项不得标记 verified。

## 14 已决策事项与风险

### 14.1 已决策

1. 首发 Windows 10/11 x64，其他桌面平台 P2。
2. 使用 Tauri 2 + React + TypeScript + Rust core + WebView2，不引入 Electron。
3. P0 直播使用 Android 现有 HTTPS/MJPEG，RTSP/ONVIF 为 P1。
4. 仅 Owner 可暂停采集，恢复必须本机确认。
5. 无账号、无云中继、无订阅、无退出后云端推送。
6. 令牌进入 Windows Credential Manager/DPAPI 保护存储。
7. PC 最多四路同屏；5 台授权设备与 5 路并发独立计数。
8. 事件前片由 Android 持续分片提供，不由 PC 事件后编码生成。

### 14.2 风险与应对

| 风险 | 应对 |
| --- | --- |
| Android HTTPS 不可用 | PC 标记不安全并拒绝令牌传输 |
| Android Member 仍可调用暂停接口 | 设备端增加 Owner 校验；未完成前不验收 P0 |
| mDNS 被路由器禁用 | 手动 IP 与端口入口 |
| WebView2 codec 支持差异 | P0 不依赖 WebCodecs；P1 建立实测矩阵 |
| 缓存被保护数据占满 | 停写告警，不删除保护数据 |
| Windows 通知权限差异 | 应用内事件中心为可靠回退 |
| 签名证书或 Updater 私钥丢失 | 密钥托管、备份和权限审计；私钥不入仓库 |
| SmartScreen 提示 | 持续使用同一签名身份，不承诺首发零提示 |

## 15 来源

### 官方技术与平台资料

- Tauri：Calling Rust from the Frontend
  https://v2.tauri.app/develop/calling-rust/
- Tauri：Calling the Frontend from Rust
  https://v2.tauri.app/develop/calling-frontend/
- Tauri：System Tray
  https://v2.tauri.app/learn/system-tray/
- Tauri：Autostart Plugin
  https://v2.tauri.app/plugin/autostart/
- Tauri：Notification Plugin
  https://v2.tauri.app/plugin/notification/
- Tauri：Updater Plugin
  https://v2.tauri.app/plugin/updater/
- Tauri：Windows Installer
  https://v2.tauri.app/distribute/windows-installer/
- Tauri：Windows Code Signing
  https://v2.tauri.app/distribute/sign/windows/
- MDN：WebCodecs API
  https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API

### 竞品资料

- Frigate 官方仓库
  https://github.com/blakeblackshear/frigate
- ZoneMinder 官方仓库
  https://github.com/ZoneMinder/zoneminder
- motionEye 官方仓库
  https://github.com/motioneye-project/motioneye
- Shinobi 当前 GitHub 仓库（仅用于确认迁移提示）
  https://github.com/ShinobiCCTV/Shinobi

### 本仓库实现依据

- `PRD-QuietSentry.md`：Android 摄像头端基线，保留不覆盖。
- `PRD-QuietSentry.html`：Android 旧 DEMO，保留不覆盖。
- `app/src/main/java/com/quietsentry/app/DeviceHttp.kt`
- `app/src/main/java/com/quietsentry/app/DeviceServer.kt`
- `app/src/main/java/com/quietsentry/app/CaptureService.kt`
- `app/src/main/java/com/quietsentry/app/EventStore.kt`
- `app/src/main/java/com/quietsentry/app/EventPlayerActivity.kt`
- `app/src/main/java/com/quietsentry/app/LanDiscovery.kt`
- `app/src/main/java/com/quietsentry/app/H264Streamer.kt`
- `app/src/main/java/com/quietsentry/app/RtspServer.kt`

## 附录 A：原 PRD 矛盾消解映射

| 原问题 | 本文消解位置 |
| --- | --- |
| PC 任务被 Android 产品替换 | 第 0、1、4、13 章 |
| 事件前 5 秒与事件触发编码矛盾 | 第 7.4、PC-FR-07、14.1 节 |
| 无账号/无云与后台通知矛盾 | 第 1.3、PC-FR-10、7.3 节 |
| TLS、HTTP+token、RTSP/ONVIF 冲突 | 第 7.1、8.4、9.2 节 |
| Member 权限与暂停冲突 | 第 3.3、PC-FR-08、9.2 节 |
| 5 人、5 台、5 路与四路同屏混淆 | 第 3.4、PC-FR-04 节 |
| 恢复码不能覆盖离线吊销 | PC-FR-03、PC-FR-11、5.3 节 |
| 受保护数据满配额死锁 | PC-FR-09、NFR-10 节 |
| 验收指标未定义与模糊描述 | 第 11、13 章 |
| 隐私遮罩 P0/P1 冲突 | 第 4.1、PC-FR-13 节 |
| 竞品价格/免费额度无来源 | 第 2.1、15 章 |
| PRD 与远端回放实现不一致 | PC-FR-07、9.1 节 |
| 损坏 MP4 被描述为可修复 | PC-FR-07、9.2 节 |
| 停止后导出行为不一致 | 第 9.2 节 |
| Android 前台服务限制表述不准 | 本文不重复该表述；以 Android 基线后续修订为准 |
