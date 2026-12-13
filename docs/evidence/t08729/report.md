# T08729 · QuietSentry 三期按钮图标化重构与视觉验证

- 任务：T08729（QuietSentry 三期）
- 项目：`D:\code\QuietSentry` / `console`（Tauri 2 + React + TypeScript）
- 验收时间：2026-12-10（初版）、2026-12-14（复审修复）
- 结论：**完成**。系统操作按钮已统一为“开源图标 + 无可见文字 + 悬浮名称/功能提示 + 点击动效”；初版验收后复审发现选中态被 hover 覆盖、提示钳制偏移、禁用对比度不足等问题，已于 2026-12-14 全量修复并重新截图验证（见第七节）。

## 一、实现结果

### 1. 统一图标按钮

新增 `console/src/ui/IconButton.tsx` 与 `iconButton.css`，所有操作按钮共用同一套行为：

- **无可见文字**：按钮常态只显示图标；`sr-only` 保留名称，读屏与自动化测试仍可定位。
- **悬浮提示**：鼠标进入 **320ms** 后出现，移出 **120ms** 后消失；首行为名称，次行为具体功能。提示先以隐藏占位测量真实宽高，再按视口钳制，箭头通过 `--arrow-offset` 跟随按钮中心。
- **点击动效**：按下 `scale(0.92)` + 主题色光环 + 水波扩散；释放后图标回弹。动效 150–550ms，不阻塞点击；`prefers-reduced-motion` 下不显示水波，键盘触发（`event.detail === 0`）也会在按钮中心补一次涟漪。
- **长任务反馈**：扫描、检测地址、配对、暂停、更新、保存密钥等按钮支持 `busy`，进行中显示旋转图标；`busy` 不设置原生 `disabled`，改用 `aria-disabled` + `aria-busy` + 点击拦截，保留键盘焦点与“进行中”状态播报。
- **可访问性**：`aria-label` 只放名称；功能描述通过 `aria-describedby` 指向按钮外的 `sr-only` 节点，读屏不会把两段文案混读。导航用 `aria-current="page"`，分段按钮用 `aria-pressed`；组件已 `forwardRef`，可被外部聚焦或测量。
- **尺寸规范**：主操作 44px，次级操作 36px，极小内联操作 30px；图标 15–21px，线性 `strokeWidth=1.9`。

### 2. 导航改为图标栏

侧栏由 232px 文字导航改为 84px 图标栏：品牌盾标、6 个导航图标、底部本地运行状态点；事件/设备数量以角标显示。导航名称与页面职责改为悬浮提示。

### 3. 图标库说明（对应任务约束）

任务约束要求优先使用项目已集成的开源 UI 库，不得新增自定义 SVG。实际情况：项目此前只有 `src/icons.tsx` 中 24 个自绘 SVG 子集，**没有集成开源图标库**，且缺少 `Ban / Radar / FlaskConical / ScanSearch / Users / UserX / KeyRound / Save` 等本任务必需的语义图标。按约束中的例外条件，引入 **lucide-react 0.468.0（ISC License）**，未新增任何自定义 SVG；并已写入 `console/README.md` 与 `package.json` / `package-lock.json`。

## 二、按钮—图标映射表

### 导航与全局

| 位置 | 原文字/原名 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 侧栏 | 监控 | `Monitor` | 监控工作台 | 四路实时画面、快照与设备状态 |
| 侧栏 | AI 值守 | `Sparkles` | AI 值守 | 场景、对话与实时判断叠层 |
| 侧栏 | 事件 | `Clock` | 事件中心 | 筛选、回看、锁定与导出事件 |
| 侧栏 | 设备 | `Smartphone` | 设备管理 | 配对、授权、诊断与移除本机记录 |
| 侧栏 | 设置 | `Settings` | 设置 | 通知、缓存、安全与模型配置 |
| 侧栏 | 在线更新 | `Download` | 在线更新 | 检查并安装已签名的新版本 |
| 顶栏 | 打开事件中心 | `Bell` | 事件中心 | 打开全部事件，筛选并回看片段 |
| 顶栏 | 查看产品边界 | `Info` | 产品边界 | 查看平台范围、角色权限与路线图 |

### 监控工作台

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 页头 | 添加设备 | `Plus` | 添加设备 | 扫描局域网并用配对码接入 Android 摄像头 |
| 画面模式 | 实时 | `Radio` | 实时画面 | 查看设备当前 MJPEG 实时画面 |
| 画面模式 | 缓存帧 | `History` | 缓存帧 | 查看最近缓存帧，不代表实时画面 |
| 布局 | 四路 | `Grid2X2` | 四路画面 | 四台设备同屏平铺 |
| 布局 | 单列 | `Rows3` | 单列画面 | 单列纵向排列，便于逐台查看 |
| 布局 | 聚焦 | `Focus` | 聚焦画面 | 放大单台设备并切换聚焦对象 |
| 最近事件 | 全部 | `ArrowRight` | 全部事件 | 打开事件中心查看全部记录 |
| 摄像机 | 聚焦此画面 | `Maximize2` | 聚焦画面 | 将该设备放大为单画面 |
| 摄像机 | 保存快照 | `Camera` | 保存快照 | 保存该设备当前画面到本机 |
| 摄像机 | 暂停采集 | `Pause` | 暂停采集 | 向该设备发送 Owner 暂停指令 |
| 摄像机 | 切换码流 | `RefreshCw` | 切换码流 | 在主码流与子码流之间切换，平衡清晰度与带宽 |
| 摄像机脚注 | MJPEG 端点 | `Link2` | MJPEG 端点 | 查看该设备的 HTTPS MJPEG 播放端点 |

### 事件中心

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 页头 | 导出事件清单 | `FileDown` | 导出事件清单 | 按当前筛选导出脱敏 CSV，不含媒体与凭据 |
| 表格行 | 详情 | `Eye` | 事件详情 | 查看该事件的片段、锁定与 AI 反馈 |
| 事件弹窗 | 锁定事件 / 解除锁定 | `Lock` / `LockOpen` | 锁定事件 / 解除锁定 | 锁定后不被普通缓存清理；解除后恢复可清理 |
| 事件弹窗 | 演示/暂停/重新演示 | `Play` / `Pause` | 演示片段回放 / 暂停演示回放 / 重新演示回放 | 播放演示片段，验证事件前 5 秒拼接 |
| 事件弹窗 | 导出片段清单 | `FileDown` | 导出片段清单 | 导出 main + prev 清单，不含媒体与凭据 |

### 设备管理

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 页头 | 添加设备 | `Plus` | 添加设备 | 扫描局域网并配对新的 Android 摄像头 |
| 不安全设备提示 | 查看发现结果 | `Radar` | 查看发现结果 | 重新查看局域网内可配对的设备 |
| 不安全设备卡片 | 不能配对 | `Ban` | 不能配对 | HTTP-only 设备不提供 TLS，Console 不会发送令牌 |
| 设备卡片 | 查看 | `Eye` | 查看 | 在监控台查看该设备的画面 |
| 设备卡片 | 诊断 | `Activity` | 诊断 | 检查连接、证书与首帧耗时 |
| 设备卡片 | 授权列表 | `Users` | 授权列表 | 查看或撤销该设备的观看端身份 |
| 设备卡片 | 移除本机记录 | `Trash2` | 移除本机记录 | 从本机移除设备，不清除设备端授权 |
| 授权弹窗 | 撤销 | `UserX` | 撤销授权 | 撤销该观看端的观看权限 |

### 设置

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 通知 | 测试通知 | `BellRing` | 测试通知 | 发送一条 Windows 本地通知，验证系统通道 |
| 存储 | 清理普通缓存（x GB） | `Eraser` | 清理普通缓存 | 释放普通缓存，保留锁定事件与最近 24 小时 |
| 审计 | 导出脱敏审计（n） | `FileDown` | 导出脱敏审计 | 导出操作类型、时间与结果，不含令牌 |
| 审计 | 生成诊断摘要 | `Activity` | 生成诊断摘要 | 汇总启动、连接与性能指标，便于排障 |
| 性能 | 刷新自检 | `RefreshCw` | 刷新自检 | 重新采样冷启动、交互反馈与事件可见耗时 |
| 性能 | 导出性能报告 | `FileDown` | 导出性能报告 | 下载本轮性能自检 JSON |
| AI 密钥 | 保存密钥 | `KeyRound` | 保存密钥 | 写入 Windows Credential Manager，不进入日志或 SQLite |
| AI 密钥 | 删除密钥 | `Trash2` | 删除密钥 | 删除该模型已保存的密钥 |
| 云模型 | 保存云模型 | `Save` | 保存云模型 | 保存 OpenAI 兼容端点配置 |
| 云模型 | 用最新真机画面测试云端 | `CloudUpload` | 测试云端 | 先请求本次上传授权，再测试云端连通性 |

### 对话框

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 通用 | 关闭 | `X` | 关闭 | 关闭当前对话框 |
| 云端授权 | 允许本次上传 | `CloudUpload` | 允许本次上传 | 仅本次发送压缩帧到云端模型 |
| 云端授权 | 跳过此事件 / 取消测试 | `CloudOff` | 跳过此事件 / 取消测试 | 不上传画面，本次云调用结束 |
| 添加设备 | 选择 / 不能配对 | `Check` / `Ban` | 选择 / 不能配对 | 选择设备进入指纹核对；HTTP-only 不允许 |
| 添加设备 | 重新扫描 | `RefreshCw` | 重新扫描 | 再次通过 mDNS 扫描设备 |
| 添加设备 | 手动输入 IP 与端口 | `Keyboard` | 手动输入地址 | 多播被禁用或跨网段时手动填写 |
| 添加设备 | 检测地址 / 正在检测地址… | `ScanSearch` | 检测地址 | 探测 HTTPS 可达性与证书类型（进行中显示旋转图标） |
| 添加设备 | 返回 | `ArrowLeft` | 返回 | 回到局域网发现结果 |
| 添加设备 | 安全配对 / 正在校验凭据… | `ShieldCheck` | 安全配对 | 校验配对码与指纹后写入本机凭据 |
| 暂停设备 | 取消 | `X` | 取消 | 不发送暂停指令，保持当前采集状态 |
| 暂停设备 | 发送暂停指令 / 正在确认… | `Pause` | 发送暂停指令 | 仅 Owner 可暂停；必须收到设备状态确认 |

### AI 值守

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 状态卡 | 开启 AI 值守 / 关闭 AI / 关闭 | `Power` / `PowerOff` | 开启 AI 值守 / 关闭 AI / 关闭 | 启用或停止本地 AI 值守 |
| 状态卡 | 立即重试 | `RefreshCw` | 立即重试 | 重新连接本地模型并恢复值守 |
| 状态卡 | 恢复 AI | `Play` | 恢复 AI | 结束隐私暂停并继续本地分析 |
| 状态卡 | 隐私暂停 | `Pause` | 隐私暂停 | 暂停画面分析，已排队事件保留 |
| 对话确认 | 确认 / 取消 | `Check` / `X` | 确认 / 取消 | 执行或放弃本次写操作 |
| 对话输入 | 发送 / 思考中… | `Send` | 发送 | 发送给本地 AI 值守；思考中显示旋转图标 |
| 判断反馈 | 撤销反馈 / 再评一次 | `Undo2` / `RotateCcw` | 撤销反馈 / 再评一次 | 撤销本次反馈或重新评价 |
| 判断反馈 | 准确 / 误报 / 漏报 | `ThumbsUp` / `TriangleAlert` / `EyeOff` | 准确 / 误报 / 漏报 | 记录判断结果并进入原因选择 |
| 场景编辑器 | 生成草稿 | `WandSparkles` | 生成草稿 | 按一句话描述生成可审阅的规则草稿 |
| 场景编辑器 | 添加时间段 | `CalendarPlus` | 添加时间段 | 为场景增加生效时间窗 |
| 场景编辑器 | 删除 | `Trash2` | 删除时间段 N | 移除该时间窗 |
| 场景编辑器 | 试运行最近 24 小时 | `FlaskConical` | 试运行最近 24 小时 | 用最近事件验证命中数与预计告警 |
| 场景编辑器 | 保存并启用 | `Save` | 保存并启用 | 校验通过后保存并立即启用 |

### 更新、片段与首次启动

| 位置 | 原文字 | 图标 | 悬浮名称 | 功能说明 |
| --- | --- | --- | --- | --- |
| 在线更新 | 重新检查 / 正在检查… | `RefreshCw` | 重新检查 | 重新读取内置 GitHub 仓库的最新 Release |
| 在线更新 | 下载并安装 / 下载与校验中… | `Download` | 下载并安装 | 下载、校验 SHA-256 后启动安装器 |
| 在线更新 | 打开发布页 | `ExternalLink` | 打开发布页 | 在浏览器查看发布说明与资产 |
| 片段播放 | 重新读取片段 | `RefreshCw` | 重新读取片段 | 重新通过安全通道下载片段 |
| 片段播放 | 播放 / 暂停 | `Play` / `Pause` | 播放 / 暂停 | 播放或暂停真实片段 |
| 首启说明 | 重新阅读说明 | `BookOpen` | 重新阅读说明 | 回到合法用途与隐私边界说明 |
| 首启说明 | 退出 Console | `LogOut` | 退出 Console | 关闭应用，不配对也不显示画面 |

> 例外：首启“拒绝并退出 / 确认并进入工作台”保留**图标 + 文字**。这是合法用途确认的安全关键操作，纯图标会增加误点风险，属于有意的合规取舍。

## 三、视觉验证

截图均为 `1600×1000` 真实运行画面（Vite + Chromium），非设计稿。

### 1. 监控工作台

![监控工作台](01-monitor.png)

- 图标栏宽度 84px，页面内容区变宽；导航、角标、状态点对齐。
- 画面模式/布局为三组图标，激活态使用主题色底与描边，和深色主题一致。
- 摄像机操作浮层按钮未遮挡画面主体；底部 MJPEG 端点收为链形小图标。

### 2. 悬浮提示（名称 + 功能）

![添加设备提示](02-tooltip-add-device.png)

- 提示出现在按钮上方，箭头对准按钮；复审修复后实测按钮中心与箭头 x 均为 41.5（delta 0px），提示未越出视口（见 `fix-02-tooltip-nav.png`）。
- 工具提示采用 Portal，避免被摄像机 `overflow:hidden` 裁切；长文案自动换行，接近边缘时整体反向钳制。

### 3. 点击动效

![按下状态](03-press-ripple.png)

- 按下时按钮缩至 0.92，外圈出现主题色光环，内部水波扩散；释放后图标回弹。
- 动效只作用于视觉层，点击回调与禁用逻辑不变。

### 4. 添加设备对话框

![添加设备对话框](04-dialog-add-device.png)

- “选择”为高对比主按钮；禁用设备改用逐色调禁用配色（ghost 文字 `rgb(154,163,161)`、对比度 7.55:1），不再几乎不可见（见 `fix-05-devices-disabled.png`）。
- 发现结果行仍保留设备名、地址、指纹等文本信息。

### 5. AI 值守与场景编辑器

![AI 值守](05-ai.png)

![场景编辑器](05b-ai-editor.png)

- 状态卡的电源按钮、对话发送、确认/取消、反馈三态均为图标按钮。
- 场景编辑器生成草稿、添加时间段、删除时间段、试运行、保存并启用均已完成图标化；草稿生成后按钮层级清晰。
- 文本型模板、场景卡片、4×3 网格、星期选择保留文字/数字，因为它们本身就是内容而不是操作名称。

### 6. 事件中心

![事件中心](06-events.png)

![事件详情](07-dialog-event.png)

- 表格操作列收为眼睛图标，行高与文字列对齐。
- 事件详情底部锁定/导出图标、演示播放按钮、反馈图标均可见且不挤压内容。

### 7. 设备管理

![设备管理](08-devices.png)

- 不安全设备卡片的 Ban 图标使用 ghost 禁用配色，实测对比度 7.55:1；Tooltip 说明“HTTP-only 不提供 TLS，Console 不会发送令牌”。
- 设备卡片四个操作（查看/诊断/授权/移除）统一 36px，删除使用红色 danger 语义，避免误触。

### 8. 设置

![设置](09-settings.png)

![清理缓存提示](09b-tooltip-clear-cache.png)

- 清理缓存从卡片底部的大按钮移到“当前占用”行内，避免悬浮在卡片边缘。
- 通知、审计、诊断、性能、密钥、云模型按钮全部图标化；“导出审计”和“诊断摘要”用不同图标区分。
- 提示框先测量真实宽度再按视口钳制，右边缘自动向左收，不再固定 150px 或溢出 1600px 视口。
- 审计卡新增“当前可导出 {n} 条审计记录”，配额行新增“可清理 {x} GB”，清空态不再只靠 tooltip 才能判断容量。

### 9. 在线更新

![在线更新](10-update.png)

- 检查中/安装中显示旋转图标；失败后刷新按钮恢复可用。
- 本机浏览器环境请求 GitHub API 返回 403（未登录限流），页面按原逻辑展示“检查失败”，与本次按钮改造无关。

### 10. 导航提示与首启

![导航提示](11-tooltip-nav.png)

![首次启动](12-first-run.png)

- 侧栏提示在图标右侧展开，不遮挡当前页面标题区域。旧截图 `11-tooltip-nav.png` 中提示被钳到 x≈160、箭头偏离约 118px，属于复审发现的缺陷证据；修复后以 `fix-02-tooltip-nav.png` 为准（箭头 delta 0px）。
- 首启合法用途页保留明确文字按钮；其余“重新阅读/退出”为图标按钮。

## 四、自动化验证

| 检查 | 结果 |
| --- | --- |
| `npx tsc --noEmit` / `tsc -b` | 通过，0 错误 |
| `npm run build` | 通过；1664 modules，`dist/assets/index-*.js` 392.86 kB（gzip 129.67 kB） |
| `npm test -- --run` | 当前工作区 **52 个文件通过 / 3 个跳过；342 项通过 / 4 项跳过**（同批提交 c1f0e87 含 T08567 收尾改动；T08729 本身不改 `ai/*` 运行逻辑） |
| `IconButton.test.tsx` | 7 项通过：名称/描述分离、提示、点击与禁用、busy、主键与键盘涟漪、reduce-motion 无涟漪、ref 转发 |
| `ai/ui/ui.test.tsx` | 22 项通过，文字型按钮改为 `sr-only` 后仍可按 `aria-label` 定位 |

## 五、取舍与后续建议

1. **侧栏改为纯图标**是本次最大的视觉变化。名称与职责完全依赖 320ms 悬浮提示；新用户首次使用可能有学习成本。若后续反馈“找不到入口”，建议增加可选的“展开侧栏”开关，而不是恢复常驻文字。
2. **次级操作大量使用 36px**（摄像机、设备卡片、表格）。桌面鼠标场景可用；若未来支持触屏 Windows 平板，建议统一提升到 40–44px。
3. **内容型控件保留文字**：AI 建议 chips、反馈原因、场景模板、场景卡片、星期/网格选择、事件列表项、开关。它们承载的是内容或选择值，不是按钮名称；强行图标化会丢失语义。统一加了按压缩放反馈。
4. **合法用途确认保留文字**：见上文例外说明。
5. 本次只改 Console 前端视觉与交互层，未改 Android、Rust core、配对协议、权限与事件数据路径。

## 六、文件清单

- 新增：`console/src/ui/IconButton.tsx`、`console/src/ui/iconButton.css`、`console/src/ui/IconButton.test.tsx`、`console/src/ui/actions.ts`
- 新增（复审拆分）：`console/src/pages/{MonitorPage,EventsPage,DevicesPage,SettingsPage}.tsx`、`console/src/pages/statusTone.ts`、`console/src/downloadText.ts`
- 修改：`console/src/App.tsx`、`FirstRunGate.tsx`、`RealClipPlayer.tsx`、`UpdatePage.tsx`
- 修改：`console/src/ai/ui/{AiQuickStatus,AiStatusPanel,ChatPanel,FeedbackBar,SceneEditor,AiKeySettings,AiModelSettings}.tsx`、`ai.css`
- 修改：`console/src/styles.css`、`console/package.json`、`console/package-lock.json`、`console/README.md`
- 证据：`docs/evidence/t08729/*.png`、`fix-0{1..5}-*.png` 与本报告

## 七、复审修复记录（2026-12-14）

复审按“高 → 中 → 低”顺序逐项修复，全部改动已通过 `tsc -b`、生产构建与目标测试。

### 高优先级（交互与可读性缺陷）

1. **选中态被 hover 覆盖**：在 `iconButton.css` 增加 `.ui-icon-button.is-active:hover:not(:disabled)`（0,5,0），在 `styles.css` 增加 `.segmented .ui-icon-button.is-active:hover:not(:disabled)`（0,6,0），选中项悬停时保持主题色。Playwright 实测：当前导航项悬停背景 `rgb(10,51,44)`，选中分段 `rgb(39,66,60)`；旧 bug 的 `rgb(32,37,36)` 不再出现。证据 `fix-01-active-nav-hover.png`。
2. **reduce-motion 下涟漪残留**：JS 的 `prefersReducedMotion()` 命中时不再起涟漪；CSS 在 `@media (prefers-reduced-motion: reduce)` 下将 `.ui-icon-button__ripple` 设为 `display:none`；另加 700ms 兜底清除动画节点，避免快速连点堆积。仅 `event.button === 0` 起涟漪。实测 `reduced_motion="reduce"` 点击后 `.ui-icon-button__ripple` 数量为 0。证据 `fix-03-reduce-motion-after-click.png`。
3. **Tooltip 固定 150px 钳制与箭头偏移**：改为两段式定位——先按按钮中心以 `visibility:hidden` 占位，`useLayoutEffect` 读取 `offsetWidth/offsetHeight` 后按视口（左右 12px padding）钳制，`below` 依据实测高度判定是否翻到下方，箭头用 `--arrow-offset` 跟随按钮中心，不再用 `half` 估算。实测按钮中心与箭头 x 均为 41.5，delta 0px，`inside_viewport=true`。证据 `fix-02-tooltip-nav.png`；旧 `11-tooltip-nav.png` 保留为缺陷对照。
4. **ghost 禁用对比度不足**：删除统一 `opacity:0.42`，按 tone 分别设置禁用前景/背景，并以 `opacity:1` 覆盖全局 `button:disabled`。ghost 禁用文字实测 `rgb(154,163,161)`、对比度 7.55:1，旧截图中几乎不可见的 Ban 图标已恢复可读。证据 `fix-05-devices-disabled.png`。

### 中优先级（语义、焦点、可发现性与回归风险）

5. **aria 语义混用**：`IconButton` 新增 `pressed` 与 `current`；`aria-label` 只放名称，功能说明移到按钮外的 `sr-only` 节点并由 `aria-describedby` 关联，避免读屏把“名称：功能”连读。`NavButton` 用 `current="page"`，`Segment` 用 `pressed`；同时删除不存在的 `nav-icon-button` / `segment-icon-button` 类名。
6. **busy 直接 disabled 导致焦点丢失**：busy 不再设原生 `disabled`，改 `aria-disabled` + `aria-busy` + 点击拦截，保留 Tab 焦点，并用 `role="status"` 播报“X 进行中，请稍候”。
7. **键盘触发无涟漪**：`onClick` 中 `event.detail === 0` 视为键盘触发，在按钮中心补一次涟漪，键盘与鼠标反馈一致。
8. **审计条数/可清理容量只在 tooltip**：设置页新增“当前可导出 {auditCount} 条审计记录”，配额行新增“可清理 {clearableGb} GB”，清空态不必悬浮也能判断。
9. **未转发 ref**：`IconButton` 改为 `forwardRef`，ref 指向原生 `button`，测试已覆盖。
10. **死 CSS 与伪元素选择器**：删除 `styles.css` 中 `.brand-copy/.brand-name/.brand-sub/.nav-label/.nav-button*/.nav-count/.local-card/.local-title/.icon-button/.mini-button/.camera-foot .foot-link/.segment` 等约 100+ 行；`.discovered-item > div > span` 改为 `.discovered-detail` 类；侧栏底部原生 `title` + 非交互 `div aria-label` 改为 `IconButton`（CircleDot，`.rail-status-button`）。
11. **并发入口未互斥**：`UpdatePage` 的“下载并安装”在 `checking` 时禁用；`AiModelSettings` 的“保存云模型”在 `testing` 时禁用，避免重复提交。
12. **测试缺口**：`IconButton.test.tsx` 从 3 条扩到 7 条（名称/描述分离、tooltip、点击/禁用、busy、主键+键盘涟漪、reduce-motion 无涟漪、ref 转发）；`ai/ui/ui.test.tsx` 的 `buttonByText` 改为优先 `aria-label` 匹配，最终 22 项通过。

### 低优先级（一致性、可维护性与窄屏入口）

13. **动效与 hover 细节**：`will-change` 只在 `.is-pulsing` 上启用；hover 去掉 `translateY(-1px)`（仅保留底色/阴影），按下统一 `scale(0.92)`。
14. **魔法数字集中**：颜色/时长/z-index/提示宽度/涟漪透明度收进 `iconButton.css` 顶部自定义属性；TS 侧集中 `TOOLTIP_DELAY_MS=320`、`TOOLTIP_HIDE_MS=120`、`TOOLTIP_GAP=10`、`VIEWPORT_PAD=12`、`ARROW_INSET=14`、`RIPPLE_SCALE=1.5`、`RIPPLE_FALLBACK_MS=700`。
15. **命名与状态**：`badge` 判定抽成 `showBadge` 并注明 0 视为无；`pulse` 改名 `pressTick`；随新定位删除 `half`。ModalFrame 关闭描述改为“结束本次操作并返回上一页”；`AiStatusPanel` 的“关闭”改为“停止 AI 值守”，`AiQuickStatus` 同步文案并删除不再使用的 `active` 变量。
16. **窄屏无侧栏入口**：<900px 新增 `.rail-toggle` 菜单按钮 + `.rail-scrim` + `.sidebar.is-open`；`App` 增加 `railOpen` 状态、Escape 关闭、`aria-expanded/aria-controls`。实测 820px 下菜单按钮可见、侧栏 `transform:none` 且 class 为 `sidebar is-open`。证据 `fix-04-mobile-drawer.png`。
17. **App.tsx 单文件膨胀**：拆出 `src/pages/MonitorPage.tsx`（含 Metric/Segment/CameraCard 与 `MonitorLayout`）、`EventsPage.tsx`、`DevicesPage.tsx`、`SettingsPage.tsx`、`pages/statusTone.ts`（`deviceStateTone`）与 `downloadText.ts`；`App.tsx` 从 3298 行降至 2362 行，并清理抽页后遗留的未使用导入。
18. **按钮文案散落**：新增 `console/src/ui/actions.ts` 文案表，集中维护所有图标按钮的 label/description（含动态文案函数），`App.tsx`、四个页面与 AI 组件统一引用；测试与读屏仍使用同一套真实文案。

### 复验结果

- `npx tsc --noEmit` 与 `npm run build`（`tsc -b && vite build`）通过，1664 modules，产物 `392.86 kB`（gzip `129.67 kB`）。
- `npx vitest run src/ui/IconButton.test.tsx src/ai/ui/ui.test.tsx`：2 文件、29 项通过。
- 全量 `npm test -- --run`：52 文件通过 / 3 跳过，342 项通过 / 4 项跳过。说明：同批提交 c1f0e87 一并收口了 T08567 的收尾改动；T08729 的源码修复本身不修改 `ai/*` 运行逻辑。
- 五张修复截图（`fix-01`…`fix-05`）为本轮真实 Edge 运行画面（1600×1000 / 820×900），非设计稿。
