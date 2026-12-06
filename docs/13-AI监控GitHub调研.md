# QuietSentry 二期 · GitHub AI 监控产品调研

> 调研日期：2026-12-06
> 调研范围：GitHub 上已公开、可访问源码或 README 的 AI 摄像头 / NVR / 视觉问答 / 看护类项目
> 用途：为 [`14-AI增强PRD.md`](14-AI增强PRD.md) 提供架构、技术栈、交互与用户痛点依据

## 0 一页结论

这次调研看了 7 个项目，覆盖四条路线：通用 NVR、AI 摄像头技能平台、视频-LLM 看护、Android 端侧 AI 安防。它们已经把「AI 能看画面」这件事验证得比较充分，但没有一个把「旧 Android 手机息屏值守 + 本地事件 + 家庭控制台 + 可解释对话」连成完整产品。

对 QuietSentry 最有价值的五个结论：

1. **成熟方案都不是“每帧都上大模型”。** Frigate 用运动检测先筛，再做目标检测；`blockops1/ai_camera_monitor` 用 YOLO 做第一道门，再让本地 Qwen3-VL 只复核候选事件；Retired-Sentinel 用 YOLO 找到人，再做后续处理。算力要花在“值得看的几帧”上。
2. **本地 VLM 已经能在事件级跑起来，但不是在手机端。** AI Baby Monitor 在消费级 GPU 上约 1 请求/秒；DeepCamera 跑在 Mac Mini / AI PC；blockops 跑在局域网内的独立主机。共同点是：VLM 放在有算力的主机，摄像头只负责采集。
3. **“检测”与“理解”是两层能力。** 检测回答“有没有人/物”，理解回答“他在做什么、危不危险、要不要告诉你”。后者才是普通家庭愿意付费/使用的部分，也是当前开源项目最薄弱的部分。
4. **通知和配置是最大体验缺口。** 多数项目最终落到 Telegram、Discord、Slack、Streamlit 或 YAML；对非技术用户来说，部署和调参门槛高，告警仍然容易疲劳。
5. **隐私不是一句口号，而是架构选择。** 本地推理、只上传事件帧、深度图/模糊化、默认不云化，都会直接影响模型选型、延迟与成本。QuietSentry 的“无账号、默认本地”与这条路线天然一致。

产品机会不是再做一个 Frigate，而是给 QuietSentry 现有监控闭环加一层「会解释、能对话、可定制」的 AI 值守员：**AI 只做建议和摘要，不替用户做决定；默认本地，不上传连续画面；所有判断都能回到证据帧和场景规则。**

## 1 方法与样本

### 1.1 选取标准

- 有公开仓库与 README，能读到架构、依赖或使用方式；
- 至少覆盖以下一种能力：目标检测、视频理解、视觉问答、自然语言规则、事件告警；
- 与“家庭摄像头 + AI 看护”相关，而不是通用大模型或纯算法论文；
- 兼顾“工程成熟度”（Frigate、Viseron）与“AI 新形态”（DeepCamera、AI Baby Monitor、blockops、Sentinel）。

### 1.2 样本

| 项目 | 路线 | 为什么选它 |
| --- | --- | --- |
| [Frigate](https://github.com/blakeblackshear/frigate) | 本地 NVR + 目标检测 | 最成熟的“运动筛选 + 目标检测 + 事件回看”工程基线 |
| [Viseron](https://github.com/roflcoopter/viseron) | 本地 NVR + 多组件 | 看“组件化 NVR”如何组织检测、录像与配置 |
| [DeepCamera](https://github.com/SharpAI/DeepCamera) | AI 摄像头技能平台 | 本地 VLM、技能协议、隐私变换、Agent 化交互 |
| [AI Baby Monitor](https://github.com/zeenolife/ai-baby-monitor) | 视频-LLM 看护 | 最贴近“带娃”场景的本地 Video-LLM 实现 |
| [ai_camera_monitor](https://github.com/blockops1/ai_camera_monitor) | 两阶段 VLM 事件管线 | YOLO 门控 + Qwen3-VL 复核 + 裁剪 + 冷却，降误报思路完整 |
| [Securade Sentinel](https://github.com/securade/sentinel) | 视觉问答原型 | 看 BLIP/VILT 时代的“看图问答”产品雏形与局限 |
| [Retired-Sentinel](https://github.com/Feebami/Retired-Sentinel-App) | Android 端侧 AI 安防 | 旧手机 + 端侧推理 + 温度/电量保护的直接参照 |

### 1.3 证据边界

以下事实来自仓库主页、README 与公开目录结构；星数为 2026-12-06 页面显示值，会继续变化。项目自报的基准成绩只作为“作者自己的观察”，没有做独立复现。用户痛点部分是从部署方式、配置方式和 README 的边界说明反推的，属于待访谈验证的产品假设，不是统计结论。

## 2 样本总览

| 项目 | 星数（约） | 许可证 | 主栈 | AI 放在哪 | 交互入口 | 最适合借鉴 |
| --- | ---: | --- | --- | --- | --- | --- |
| Frigate | 38.3k | MIT | Python / OpenCV / TensorFlow / React | 本地 NVR 主机，GPU/加速器可选 | Web UI、Home Assistant、MQTT | 运动门控、检测进程隔离、区域/遮罩、事件保留 |
| Viseron | 3.7k | MIT | Python / Docker / 前端 Web | 本地 Docker 主机 | Web 配置、组件 | 组件化、检测/录像/配置解耦 |
| DeepCamera | 3.2k | MIT | Python / YOLO26 / llama.cpp / VLM | Mac Mini / AI PC / 边缘设备 | Aegis 桌面端、Telegram/Discord/Slack | 技能协议、VLM 路由、隐私变换、Agent 对话 |
| AI Baby Monitor | 521 | MIT | Python / vLLM / Qwen2.5-VL / Redis / Streamlit | 本地 GPU 主机 | Streamlit、蜂鸣提醒 | 视频-LLM 事件判断、规则 YAML、低干扰告警 |
| ai_camera_monitor | 149 | 未见明确许可证 | Python / YOLO / Qwen3-VL / Telegram | 局域网独立主机 | Telegram、HTTP/MCP | YOLO 门控 + VLM 复核 + 运动裁剪 + 冷却 |
| Sentinel | 31 | Apache-2.0 | Python / BLIP / VILT / Streamlit | 本地 Python 进程 | Streamlit | 视觉问答交互原型 |
| Retired-Sentinel | 3 | MIT | Kotlin / CameraX / YOLO / ML Kit / FaceNet | Android 手机端 | Android App、Telegram | 端侧管线、滚动缓冲、温度/电量保护 |

## 3 逐项目拆解

### 3.1 Frigate：把“什么时候值得检测”做成工程

**定位与事实。** Frigate 是面向 Home Assistant 的本地 NVR，用 OpenCV + TensorFlow 做实时目标检测；支持 GPU / AI 加速器，支持 RTSP 重推流、WebRTC/MSE 低延迟观看、按检测对象设置录像保留、区域与遮罩编辑、MQTT 集成。README 明确说它“只在必要的地方、必要的时候找对象”，并用多进程保证实时性。

**实现逻辑。**

```text
RTSP 摄像头
  → 低开销运动检测（决定哪里需要看）
  → 目标检测（独立进程，按区域/帧率）
  → 事件/录像/保留策略
  → MQTT / Home Assistant / Web UI
```

**技术栈。** Python 服务端、OpenCV、TensorFlow、React Web UI；通过 Docker 部署，检测器可替换（Coral、TensorRT、OpenVINO 等）。

**用户体验。** 对技术型用户很友好：Web UI 能看多机位、时间线、区域编辑器；对普通家庭不友好：需要理解 Docker、检测器、MQTT、YAML、硬件加速。

**用户痛点/边界。**

- 装起来重：Docker、摄像头 RTSP、检测器、Home Assistant 集成，每一步都能劝退非技术用户。
- 检测是“框”和“标签”，不是“解释”：它告诉你“person”，不会告诉你“宝宝醒了”或“老人在门口徘徊了 3 分钟”。
- 调参成本高：区域、阈值、保留策略都要自己试；误报和漏报的反馈闭环主要靠用户改配置。
- 硬件门槛：README 直接建议 GPU / AI 加速器。

**对 QuietSentry 的启示。** 不要重做 NVR。QuietSentry 已经有配对、息屏值守、事件、回放和 Console；AI 应该订阅现有事件，而不是另起一条采集链路。Frigate 的“运动门控 + 检测进程隔离 + 区域/遮罩”可以直接作为 AI 前置过滤器的设计参照。

### 3.2 Viseron：组件化能走多远

**定位与事实。** Viseron 是自托管、纯本地的 NVR 与 AI 计算机视觉软件，支持目标检测、运动检测、人脸识别、车牌识别等；通过 Docker 运行，内置 Web 配置界面，功能由组件（components）拼装。

**实现逻辑。** 摄像头 → 组件（运动/检测/录像/通知）→ Web 前端与配置。每个能力是一个可配置组件，用户按需启用。

**技术栈。** Python、Docker、Web 前端；检测器支持 Coral、CUDA、Darknet、EdgeTPU、TensorFlow、YOLO 等。

**用户体验。** 比 Frigate 更“平台化”，但仍然是自托管产品的思路：先理解组件，再理解配置。对愿意折腾的极客友好，对家庭用户不友好。

**用户痛点/边界。**

- 组件化带来灵活性，也带来“我该开哪个组件”的认知负担。
- 人脸识别/车牌识别是能力，不是产品场景；普通家庭不想先成为运维。
- 没有自然语言层，用户仍要自己把需求翻译成配置。

**对 QuietSentry 的启示。** AI 能力也应该组件化，但**对用户只暴露场景，不暴露组件**。内部可以有“门控、复核、摘要、对话、日报”多个模块，界面上只呈现“宝宝看护/作业陪伴/门口提醒”这样的场景卡。

### 3.3 DeepCamera：把 AI 摄像头做成“技能平台”

**定位与事实。** DeepCamera 是开源 AI 摄像头技能平台、AI NVR 与 CCTV 监控系统；支持本地 VLM 视频分析（Qwen、DeepSeek、SmolVLM、LLaVA、MiniCPM-V 等）与 YOLO26 检测；通过 Aegis 桌面端连接摄像头、模型和用户，支持 Telegram / Discord / Slack 对话；技能以 `SKILL.md` 清单和 JSONL stdin/stdout 协议组织，检测技能可替换后端（TensorRT / CoreML / OpenVINO / ONNX / Coral TPU）。

**实现逻辑。**

```text
Camera Feed
  → Frame Governor（约 5 FPS）
  → 检测技能（YOLO26，JSONL 协议）
  → Aegis IPC
  → Live Overlay / Alerts
  ↓
VLM 分析（Qwen / DeepSeek / SmolVLM / LLaVA）
  ↓
Agent 对话 / Telegram / Discord / Slack
```

**技术栈。** Python、llama.cpp / vLLM、YOLO26、ONNX/TensorRT/OpenVINO/CoreML、Docker、桌面端 Aegis；技能注册表 `skills.json`。

**值得注意的设计。**

- **技能协议统一**：检测技能都通过 JSONL 输入输出，Aegis 不关心后端是 GPU 还是 Coral；这降低了“换模型/换硬件”的耦合。
- **帧率治理**：Frame Governor 把送检帧率控制在约 5 FPS，避免 VLM 被连续视频拖垮。
- **隐私变换**：提供深度图匿名化技能（Depth Anything v2），可只显示深度图或叠加，隐藏人脸、衣着与身份。
- **评估意识**：HomeSec-Bench 用 143 个测试覆盖场景理解、安防分类、工具调用、提示注入、隐私合规、告警路由；项目自报在 Mac M1 Mini 8GB 上，本地 Qwen3.5-4B 39/54、云 GPT-5.2 46/48、混合 53/54。这个结果不能当成通用结论，但它说明“本地 + 云混合路由”在成本与准确率之间有意义。

**用户体验。** 能力很强，但系统复杂度也高：Aegis、技能、模型、硬件后端、消息通道，每一层都要配置。它更像“AI 摄像头玩家的 IDE”，不是“家庭用户打开就能用”的产品。

**用户痛点/边界。**

- 技能多，选择困难；模型多，硬件适配复杂。
- 本地小模型的能力有限，复杂场景需要云模型；但云模型又带来隐私与成本问题。
- 消息通道是 Telegram/Discord/Slack，不是家庭 App；没有 QuietSentry 这种设备配对、成员权限、事件回看的完整闭环。

**对 QuietSentry 的启示。**

- 采用“门控 → 复核 → 对话”的分层，不要把所有问题丢给一个 VLM。
- 把“模型路由”做成显式产品能力：本地优先、云端可选、每个场景单独授权。
- 技能协议的思想可以借用：AI 能力用稳定的内部接口（`analyze_event`、`answer_question`、`draft_scene`）解耦，UI 不绑死某个模型。
- 隐私变换（模糊、裁剪、深度图）应作为发送前的必经管线，而不是可选项。

### 3.4 AI Baby Monitor：视频-LLM 看护的最小可行形态

**定位与事实。** 这是一个本地 Video-LLM 看护项目：把摄像头流按规则交给 Qwen2.5-VL（通过 vLLM 服务），如果规则被违反，只发出一次轻柔的蜂鸣，让家长抬头看一眼；提供 Streamlit 实时面板与 LLM 推理日志；规则写在 YAML 里；支持多房间。

**实现逻辑。**

```text
摄像头（webcam / RTSP）
  → stream_to_redis.py：短实时帧队列 + 长间隔抽帧队列
  → run_watcher.py：取最近 N 帧 + 规则文本 → 本地 vLLM（Qwen2.5-VL）
  → 结构化 JSON（should_alert 等）
  → 日志 / 蜂鸣 / Streamlit
```

**技术栈。** Python、Redis、vLLM、Qwen2.5-VL、Streamlit、Docker Compose；首次运行下载约 6GB 模型；消费级 GPU 上约 1 请求/秒。

**用户体验。** 非常克制：不推送长视频，不要求用户一直盯屏幕，只发一声蜂鸣；规则是自然语言（YAML 字符串），比传统阈值配置更接近家长的表达。缺点是仍然要 Docker、GPU、YAML，且明确声明“不能替代成人看护”。

**用户痛点/边界。**

- 硬件门槛：GPU + Docker + 6GB 模型下载，普通家庭很难独立完成。
- 规则是 YAML，不是产品化的“场景编辑器”；改规则要编辑文件、重启进程。
- 没有事件管理、回看、成员权限、移动端；Streamlit 是开发者面板，不是家庭控制台。
- 只看画面，不处理音频；对“哭声”这类关键信号没有覆盖。
- 项目自己也承认是实验性工具，不能替代成人看护。

**对 QuietSentry 的启示。**

- “一声蜂鸣”的低干扰告警值得借鉴：AI 告警不是越多越好，而是“值得抬头看一眼”。
- 自然语言规则 + 结构化输出的组合可行；QuietSentry 要把它产品化为“场景编辑器 + 预览 + 版本化”，而不是让用户写 YAML。
- 事件级抽帧（不是连续视频）是控制算力与隐私的关键。
- 带娃场景必须明确“辅助看护，不替代成人监护”，并把这句话放进首次开启 AI 的确认页。

### 3.5 ai_camera_monitor：两阶段 VLM 管线的降误报样本

**定位与事实。** 这是一个面向农场/庭院的本地方案：IP 摄像头有运动事件时，先拉取事件前后几帧，用 YOLO 做第一道门过滤明显噪声，再用本地 Qwen3-VL 复核主体并抽取结构化属性（颜色、车身、品牌/型号、品种、数量、是否可见人脸），按摄像头设置置信度阈值与冷却时间，最后通过 Telegram 发最多三条消息：广角告警、运动主体特写、（如识别到）结构化匹配。

**实现逻辑（9 段线性管线）。**

```text
摄像头 webhook
  → 环形缓冲取帧（12 帧 PNG）
  → 每摄像头冷却
  → YOLO 门控
  → VLM 复核类别
  → VLM 抽取结构化属性
  → 已知主体匹配（Tier-2 cosine）
  → Telegram 格式化
  → 发送
```

**技术栈。** Python 单进程、YOLOv8n ONNX、任意 OpenAI 兼容的本地 Qwen3-VL 服务（llama.cpp / vLLM）、Telegram Bot、MCP/HTTP 只读接口；面向 Reolink 摄像头，macOS launchd 守护。

**用户体验。** 对“告警疲劳”有直接回应：不是每个运动都发，而是先筛、再理解、再裁剪，只把移动主体发给你；每摄像头独立阈值，风口摄像头可以更严格，安静车道可以更宽松。代价是部署非常“农场极客”：Reolink 专用、macOS、配置文件、Telegram。

**用户痛点/边界。**

- 硬件/摄像头绑定强：Reolink + macOS + 本地 VLM 服务，迁移成本高。
- 配置靠 `.env`、JSON、TOML，普通用户无法维护。
- 只有 Telegram，没有家庭 App、成员权限、事件回看。
- VLM 仍可能误判；项目用阈值、冷却、裁剪、匹配来降噪，但不能消除。

**对 QuietSentry 的启示。**

- 这是我们最应该借鉴的管线：**YOLO 门控 → VLM 复核 → 结构化属性 → 场景规则判定 → 冷却/去重 → 通知**。
- “运动感知裁剪”很重要：只把移动主体裁出来给 VLM，既省 token，也减少背景干扰。
- 每摄像头/每场景独立阈值，比全局一个阈值更符合家庭不同房间的差异。
- 通知应带“证据帧 + 一句解释”，而不是只给一个标签。

### 3.6 Securade Sentinel：视觉问答的产品雏形

**定位与事实。** Sentinel 是一个 AI 视频监控与分析应用，支持本地视频、摄像头、RTSP；用 Salesforce BLIP 做实时视频字幕，用 VILT 做自然语言视觉问答；提供 Streamlit 界面，持续监控并分析。

**实现逻辑。**

```text
视频源（文件 / webcam / RTSP）
  → 抽帧
  → BLIP 图像描述
  → VILT 视觉问答
  → Streamlit 展示
```

**技术栈。** Python、PyTorch、Transformers、OpenCV、Streamlit；模型是 BLIP image captioning 与 VILT VQA。

**用户体验。** 能演示“问画面问题”的概念，但更像实验室 Demo：没有设备配对、没有事件生命周期、没有权限、没有多摄像头管理、没有告警降噪；BLIP/VILT 的能力也偏早期，复杂场景理解有限。

**用户痛点/边界。**

- 原型级：没有产品化的安全、权限、审计、恢复。
- 视觉问答是“单帧问答”，缺少时间上下文与事件记忆。
- 没有把问答和“监控任务”连起来：用户问完，系统不会持续按这个意图值守。

**对 QuietSentry 的启示。**

- 对话不能只是“看图说话”，必须能查事件、解释告警、修改场景，形成闭环。
- 单帧 VQA 不够；要带时间范围、事件 ID、场景规则。
- 原型的技术选型会过时，但“自然语言访问视频”这个交互方向成立。

### 3.7 Retired-Sentinel：旧 Android 手机的端侧 AI 参照

**定位与事实。** 把闲置 Android 手机变成本地 AI 安防相机：CameraX 采集，YOLO 做人形检测，ML Kit 裁人脸，FaceNet 做身份匹配；陌生人触发时把滚动缓冲编码成 MP4，通过 Telegram 发送；提供宽限期、事件超时、置信度阈值、身份匹配阈值；可调分辨率/帧率做温度与电量保护；所有推理在端侧，不上传云。

**实现逻辑。**

```text
CameraX 流
  → YOLO 人形检测
  → ML Kit 人脸裁剪
  → FaceNet 身份匹配
  → 安全状态机（宽限期 / 超时 / 阈值）
  → 滚动缓冲 → MP4 → Telegram
```

**技术栈。** Kotlin、CameraX、YOLO（README 同时出现 YOLO26 与 YOLOv8 的表述）、ML Kit、FaceNet、JCodec、OkHttp；MIT。

**用户体验。** 对“旧手机再利用”很直接：装上 APK、给相机权限、配置 Telegram、把人脸录入安全身份，就能跑。缺点是只有 Android 端，没有通用观看端/多设备管理；Telegram 是唯一远程入口；持续推理对旧手机发热压力大，项目自己也建议降 FPS。

**用户痛点/边界。**

- 端侧算力/发热限制明显；持续高帧率推理不现实。
- 人脸身份识别涉及生物特征，产品合规与家庭信任成本高；QuietSentry 明确不做身份识别。
- 没有 Console、没有事件时间线、没有成员权限。
- 依赖 Telegram，不适合不想把家庭画面交给第三方消息平台的用户。

**对 QuietSentry 的启示。**

- 旧手机可以做“传感器 + 门控”，但不要把重 VLM 放在手机上；这与 QuietSentry 现有 480p 长稳测试的结论一致。
- 滚动缓冲、宽限期、冷却、温度/电量保护是端侧值守的必要设计。
- 身份识别不做；用“有人/无人、在不在区域、停留多久”这类非身份特征满足看护需求。

## 4 横向对比

### 4.1 架构谱系

| 形态 | 代表 | 优点 | 局限 |
| --- | --- | --- | --- |
| 运动门控 + 目标检测 | Frigate、Viseron | 成熟、低算力、可实时 | 只有标签，没有语义解释 |
| 检测 + VLM 复核 | blockops、DeepCamera | 降误报、能输出结构化描述 | 依赖本地 VLM 主机，管线复杂 |
| 视频-LLM 看护 | AI Baby Monitor | 自然语言规则、场景理解强 | GPU/部署门槛高，实验性 |
| 视觉问答原型 | Sentinel | 交互直观 | 无事件/权限/产品化 |
| Android 端侧 AI | Retired-Sentinel | 隐私、离线、旧手机复用 | 算力/发热/身份合规限制 |

### 4.2 技术栈对比

| 层 | 常见选择 | 观察 |
| --- | --- | --- |
| 采集 | RTSP、CameraX、webcam、文件 | 家庭产品要处理手机摄像头、RTSP 摄像头、离线文件三种输入 |
| 门控 | 运动检测、YOLO nano、MobileNet | 必须在 VLM 之前，否则成本不可控 |
| 检测 | YOLO 系列、TensorFlow、OpenCV | 成熟、可替换；CPU 也能跑小模型 |
| 理解 | Qwen2.5-VL、Qwen3-VL、LLaVA、SmolVLM、BLIP/VILT | 本地小模型 + 云模型混合是现实路线 |
| 推理服务 | vLLM、llama.cpp、OpenAI 兼容接口 | “OpenAI 兼容”正在成为本地模型的通用接口 |
| 编排 | Python 单进程、Redis 队列、Docker、技能协议 | 事件级队列比连续视频简单可靠 |
| 交互 | Web、Streamlit、Telegram/Discord/Slack | 家庭产品缺一个统一、低打扰的控制台 |
| 存储 | 本地磁盘、SQLite、事件片段 | 事件化存储比 24/7 全量云存更符合隐私与成本 |

### 4.3 交互形态对比

| 交互 | 代表 | 适合谁 | 问题 |
| --- | --- | --- | --- |
| Web NVR 工作台 | Frigate、Viseron | 技术用户 | 配置重、学习曲线陡 |
| 桌面 Agent + 消息机器人 | DeepCamera | AI 玩家 | 多平台跳转、不是家庭 App |
| Streamlit 面板 | AI Baby Monitor、Sentinel | 开发者 | 不是消费级 UI |
| Telegram 机器人 | blockops、Retired-Sentinel | 极客/农场 | 依赖第三方、缺权限与回看 |
| Android App | Retired-Sentinel | 单机用户 | 无多设备/Console |

### 4.4 用户痛点（从部署与架构反推，待访谈验证）

1. **装不起来。** Docker、GPU、RTSP、YAML、模型下载，任何一步都可能失败；失败后没有可读的恢复路径。
2. **告警太吵。** 运动就报、影子也报、宠物也报；用户最后关掉通知，等于没有监控。
3. **看不懂。** 只给“person / car”标签，不解释“他在做什么、为什么值得看”。
4. **不会配。** 想要“宝宝爬出围栏提醒我”，却要学阈值、区域、规则文件。
5. **不敢用。** 家庭画面、儿童、老人都是高敏感数据；云模型能力强，但用户不知道数据去了哪。
6. **问不了。** 想追问“刚才有人吗”“宝宝睡了吗”，只能自己拖时间线。
7. **连不起来。** 检测、录像、通知、回看分散在多个工具；没有一条从事件到解释再到行动的闭环。
8. **旧手机扛不住。** 持续端侧 AI 推理发热、耗电、降频；长稳与画质难以兼顾。

## 5 对 QuietSentry 的产品启示

### 5.1 机会

- **已有闭环是壁垒。** 配对、息屏值守、事件、回放、Console、成员权限都已经有基础；AI 只要接在事件之后，不需要重建采集。
- **手机不跑 VLM。** 手机继续做低功耗门控与录制，VLM 放 Console；既保护长稳，又能随 PC 升级模型。
- **家庭场景比“安防”更宽。** 带娃、作业陪伴、老人/宠物、门口/厨房，都是“理解 + 提醒”，不是“抓坏人”。
- **自然语言是差异化。** 把“宝宝爬出围栏提醒我”编译成结构化规则，并让用户预览、试运行、再启用；这是现有开源项目没有做好的。
- **本地优先是信任基础。** 默认不上传连续画面；云模型只在用户明确授权的场景、按事件帧调用；每次调用可见、可审计、可关闭。
- **对话要带证据。** 回答必须能点回事件、时间、画面；不能是“模型觉得”。

### 5.2 不做什么

- 不做陌生人脸识别、身份库比对、情绪识别、健康诊断。
- 不承诺跌倒/突发疾病的自动救援；AI 只能提示“可能风险，请查看”。
- 不做 24/7 连续视频上云，不做产品自有账号与订阅。
- 不让 AI 直接控制门锁、警报器、摄像头云台等高风险执行器；P0 只做通知、录制、语音提醒。
- 不把“作业辅导”做成自动判卷/替孩子写作业；P0/P1 只做陪伴、离桌提醒、家长远程查看。
- 不把 Telegram/Discord 作为家庭主入口；可作为 P2 集成，不是核心体验。

### 5.3 建议的产品结构

```text
监控（现有）
  └─ 实时画面 + AI 状态叠层 + AI 侧栏
事件（现有）
  └─ AI 摘要、AI 置信度、证据帧、误报反馈
AI 场景（新增）
  └─ 模板 + 自然语言创建 + 区域/时间/动作 + 试运行
对话（新增，侧栏/全屏）
  └─ 问现在、问过去、问原因、改场景
设置（现有）
  └─ 模型与隐私、成本上限、数据保留、审计
```

详细需求见 [`14-AI增强PRD.md`](14-AI增强PRD.md)。

## 6 验证计划

调研结论要变成产品决策，还需要补三类验证：

1. **模型能力验证**：用 QuietSentry 真实 480p/720p 片段，按“宝宝看护、作业陪伴、门口徘徊、厨房安全”各 50 条做小测试集，比较本地 Qwen2.5-VL-3B、本地 Qwen3-VL-4B、云模型的准确率/延迟/成本。重点看误报率，而不是只看召回。
2. **用户验证**：找 5 位有孩家庭/与老人同住家庭，完成“创建场景 → 收到一次 AI 告警 → 查看证据 → 反馈误报”的完整任务，记录首次完成时间与卡点。
3. **长稳验证**：AI 只跑在 Console，确认 Android 端 480p 2 小时/7 天温升、电量、帧率不因 AI 回传而回退；Console 侧记录 CPU/GPU/内存与队列积压。

## 7 来源

### 仓库主页

- Frigate: https://github.com/blakeblackshear/frigate
- Viseron: https://github.com/roflcoopter/viseron
- DeepCamera: https://github.com/SharpAI/DeepCamera
- AI Baby Monitor: https://github.com/zeenolife/ai-baby-monitor
- ai_camera_monitor: https://github.com/blockops1/ai_camera_monitor
- Securade Sentinel: https://github.com/securade/sentinel
- Retired-Sentinel: https://github.com/Feebami/Retired-Sentinel-App

### 本仓库既有依据

- [`PRD-QuietSentry.md`](PRD-QuietSentry.md) §2 调研基线、§7 事件/告警/回看、§10 技术实现要点
- [`PRD-QuietSentry-PC.md`](PRD-QuietSentry-PC.md) §8 Windows 技术架构、§9 Android 接入事实
- [`03-技术方案与架构设计.md`](03-技术方案与架构设计.md) §3 采集管线、§9.1 端侧检测算力分档
- [`08-体验与UI优化PRD.md`](08-体验与UI优化PRD.md) §2 竞品体验对比
