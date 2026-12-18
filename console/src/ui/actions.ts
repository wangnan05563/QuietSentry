/**
 * 图标按钮的统一文案表。
 *
 * 图标按钮没有可见文字，悬浮提示就是用户理解操作的唯一入口。文案散落在页面里时，
 * 同一个动作在不同位置容易出现措辞漂移（例如「添加设备」在监控台写「用配对码接入」，
 * 在设备页写「配对新的摄像头」）。这里集中维护 label / description：
 * - label 进入 aria-label，必须短、可朗读，不与 description 重复；
 * - description 进入 sr-only + tooltip，说明动作结果或限制条件，而不是复述 label。
 */
export const ACTION_COPY = {
  // 顶栏与主导航
  openRail: { label: "打开导航", description: "展开或收起左侧页面导航" },
  closeRail: { label: "收起导航", description: "展开或收起左侧页面导航" },
  topEvents: { label: "事件中心", description: "打开全部事件，筛选并回看片段" },
  productBounds: { label: "产品边界", description: "查看平台范围、角色权限与路线图" },
  navMonitor: { label: "监控工作台", description: "四路实时画面、快照与设备状态" },
  navConnections: { label: "连接监控", description: "连接健康总览、链路曲线、日志与诊断包" },
  navCamera: { label: "PC 摄像头", description: "本机摄像头预览、节点服务、配对与远程观看" },
  navAi: { label: "AI 值守", description: "场景、对话与实时判断叠层" },
  navEvents: { label: "事件中心", description: "筛选、回看、锁定与导出事件" },
  navDevices: { label: "设备管理", description: "配对、授权、诊断与移除本机记录" },
  navSettings: { label: "设置", description: "通知、缓存、安全与模型配置" },
  navUpdate: { label: "在线更新", description: "检查并安装已签名的新版本" },
  localRuntime: { label: "本地运行", description: "无产品账号 · 无云中继 · 仅访问同一局域网" },
  closeDialog: { label: "关闭", description: "结束本次操作并返回上一页" },

  // 云端上传授权
  allowUpload: {
    label: "允许本次上传",
    description: (frameCount: number) => `仅本次把 ${frameCount} 张压缩帧发送到云端模型`,
  },
  denyCloudTest: { label: "取消测试", description: "不上传画面，本次云调用直接结束" },
  denyCloudEvent: { label: "跳过此事件", description: "不上传画面，本次云调用直接结束" },

  // 配对向导
  discoveryChoose: {
    label: "选择",
    description: (name: string) => `选择 ${name}，进入指纹核对与配对码校验`,
  },
  discoveryCannotPair: { label: "不能配对", description: "HTTP-only 设备不提供 TLS，不能配对" },
  rescan: { label: "重新扫描", description: "再次通过 mDNS 扫描局域网内的 QuietSentry 设备" },
  manualAddress: { label: "手动输入地址", description: "多播被禁用或跨网段时，手动填写 IP 与端口" },
  probeAddress: { label: "检测地址", description: "探测该地址的 HTTPS 可达性与证书类型" },
  backToDiscovery: { label: "返回", description: "回到局域网发现结果，重新选择设备" },
  securePair: { label: "安全配对", description: "校验配对码与证书指纹后写入本机凭据" },
  revokeAuthorization: {
    label: "撤销授权",
    description: (name: string) => `撤销 ${name} 的观看权限`,
  },
  cancelRemove: { label: "取消", description: "保留本机记录与配对凭据" },
  confirmRemove: { label: "确认移除", description: "删除本机记录与配对凭据；设备端授权不受影响" },
  cancelPause: { label: "取消", description: "不发送暂停指令，保持当前采集状态" },
  sendPause: { label: "发送暂停指令", description: "仅 Owner 可暂停；必须收到设备状态确认才算成功" },

  // 事件详情
  lockEvent: { label: "锁定事件", description: "锁定后，该事件不会被普通缓存清理覆盖" },
  unlockEvent: { label: "解除锁定", description: "解除锁定后，该事件可被普通缓存清理" },
  demoPlay: { label: "演示片段回放", description: "播放演示片段，验证事件前 5 秒拼接" },
  demoPause: { label: "暂停演示回放", description: "暂停当前演示片段" },
  demoReplay: { label: "重新演示回放", description: "从头重新播放演示片段" },
  exportClipList: { label: "导出片段清单", description: "导出该事件的 main + prev 清单，不含媒体与凭据" },

  // 设备管理页
  devicesAdd: { label: "添加设备", description: "扫描局域网并配对新的 Android 摄像头" },
  viewDiscovery: { label: "查看发现结果", description: "重新查看局域网内可配对的设备" },
  cannotPair: { label: "不能配对", description: "HTTP-only 设备不提供 TLS，Console 不会发送令牌" },
  deviceView: { label: "查看", description: (name: string) => `在监控台查看 ${name} 的画面` },
  deviceDiagnose: { label: "诊断", description: (name: string) => `检查 ${name} 的连接、证书与首帧耗时` },
  deviceAuthorize: { label: "授权列表", description: (name: string) => `查看或撤销 ${name} 的观看端身份` },
  deviceRemove: { label: "移除本机记录", description: (name: string) => `从本机移除 ${name}，不会清除设备端授权` },

  // 事件中心页
  exportEvents: { label: "导出事件清单", description: "按当前筛选导出脱敏 CSV，不含媒体与凭据" },
  eventDetail: {
    label: "事件详情",
    description: (title: string) => `查看「${title}」的片段、锁定与 AI 反馈`,
  },

  // 监控工作台
  monitorAdd: { label: "添加设备", description: "扫描局域网并用配对码接入 Android 摄像头" },
  modeLive: { label: "实时画面", description: "查看设备当前 MJPEG 实时画面" },
  modeCached: { label: "缓存帧", description: "查看最近缓存帧，不代表实时画面" },
  layoutQuad: { label: "四路画面", description: "四台设备同屏平铺" },
  layoutColumn: { label: "单列画面", description: "单列纵向排列，便于逐台查看" },
  layoutFocus: { label: "聚焦画面", description: "放大单台设备并切换聚焦对象" },
  allEvents: { label: "全部事件", description: "打开事件中心查看全部记录" },
  cameraFocus: { label: "聚焦画面", description: (name: string) => `将 ${name} 放大为单画面` },
  saveSnapshot: { label: "保存快照", description: (name: string) => `保存 ${name} 当前画面到本机` },
  pauseCapture: { label: "暂停采集", description: (name: string) => `向 ${name} 发送 Owner 暂停指令` },
  switchStream: { label: "切换码流", description: "在主码流与子码流之间切换，平衡清晰度与带宽" },
  mjpegEndpoint: { label: "MJPEG 端点", description: "查看该设备的 HTTPS MJPEG 播放端点" },

  // 设置页
  testNotification: { label: "测试通知", description: "发送一条 Windows 本地通知，验证系统通道" },
  clearCache: {
    label: "清理普通缓存",
    description: (clearableGb: string) => `释放 ${clearableGb} GB 普通缓存，保留锁定事件与最近 24 小时`,
  },
  exportAudit: {
    label: "导出脱敏审计",
    description: (auditCount: number) => `导出 ${auditCount} 条操作类型、时间与结果，不含令牌`,
  },
  exportDiagnostics: { label: "生成诊断摘要", description: "汇总启动、连接与性能指标，便于排障" },
  refreshPerformance: { label: "刷新自检", description: "重新采样冷启动、交互反馈与事件可见耗时" },
  exportPerformance: { label: "导出性能报告", description: "下载本轮性能自检 JSON，便于归档对比" },

  // AI 设置与值守
  aiSaveKey: { label: "保存密钥", description: "把 API Key 写入 Windows Credential Manager，不进入日志或 SQLite" },
  aiDeleteKey: { label: "删除密钥", description: "删除该模型已保存在本机的密钥" },
  aiSaveModel: { label: "保存云模型", description: "保存 OpenAI 兼容端点配置，仍需场景允许云并在每次上传前确认" },
  aiTestCloud: { label: "测试云端", description: "用最新真机画面测试云端连通性，会先请求本次上传授权" },
  aiStart: { label: "开启 AI 值守", description: "启用本地 AI 值守，开始读取场景需要的画面" },
  aiRetry: { label: "立即重试", description: "重新连接本地模型并恢复值守" },
  aiResume: { label: "恢复 AI", description: "结束隐私暂停并继续本地分析" },
  aiPause: { label: "隐私暂停", description: "暂停画面分析，已排队事件保留" },
  aiStop: { label: "停止 AI 值守", description: "关闭 AI 值守并停止本地模型调用" },
} as const;
