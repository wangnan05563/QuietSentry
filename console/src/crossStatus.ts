export type UnifiedState =
  | "unknown"
  | "discovering"
  | "unpaired"
  | "connecting"
  | "online"
  | "reconnecting"
  | "offline"
  | "paused"
  | "masked"
  | "auth_expired"
  | "insecure"
  | "error";

export interface ErrorDescriptor {
  code: string;
  title: string;
  action: string;
  recovery: string;
  retryable: boolean;
}

const STATE_ACTIONS: Record<UnifiedState, { label: string; action: string }> = {
  unknown: { label: "未知", action: "重新发现或手动添加设备地址" },
  discovering: { label: "发现中", action: "等待 mDNS 结果，必要时改用局域网地址" },
  unpaired: { label: "未配对", action: "输入设备配对码并核对指纹" },
  connecting: { label: "连接中", action: "等待首次状态响应" },
  online: { label: "在线", action: "无需处理" },
  reconnecting: { label: "重连中", action: "显示重试次数与倒计时，可手动立即重试" },
  offline: { label: "离线", action: "检查设备供电与局域网，稍后重试" },
  paused: { label: "已暂停", action: "在授权终端继续，或联系 Owner" },
  masked: { label: "隐私遮罩", action: "由设备端解除遮罩，Console 不提供开关" },
  auth_expired: { label: "授权过期", action: "重新配对或由 Owner 重新授权" },
  insecure: { label: "不安全", action: "改用 HTTPS + 证书 pin，禁止明文传输" },
  error: { label: "连接异常", action: "查看错误码并按提示恢复连接" },
};

const ERROR_CATALOG: Record<string, ErrorDescriptor> = {
  E_AUTH_EXPIRED: {
    code: "E_AUTH_EXPIRED",
    title: "授权已过期",
    action: "重新配对",
    recovery: "打开设备详情，输入新的配对码并核对证书指纹。",
    retryable: true,
  },
  E_PERMISSION_DENIED: {
    code: "E_PERMISSION_DENIED",
    title: "权限不足（403 业务拒绝）",
    action: "查看设备授权说明",
    recovery: "该类 403（如 owner_required）不会使授权失效，也不停止自动重连；按提示联系 Owner 授权或改用有权限的操作。",
    retryable: true,
  },
  E_TOO_MANY_REQUESTS: {
    code: "E_TOO_MANY_REQUESTS",
    title: "请求过于频繁（429）",
    action: "稍后重试",
    recovery: "设备端观看人数已达上限或触发限流；不触发停连，按退避节奏重试。",
    retryable: true,
  },
  E_CONFLICT: {
    code: "E_CONFLICT",
    title: "设备忙（409）",
    action: "稍后重试",
    recovery: "设备端已有互斥操作（如配对冷却）；不触发停连，按退避节奏重试。",
    retryable: true,
  },
  E_PAIRING_REQUIRED: {
    code: "E_PAIRING_REQUIRED",
    title: "设备未配对",
    action: "重新配对",
    recovery: "确认设备处于配对模式，使用一次性配对码完成绑定。",
    retryable: true,
  },
  E_FINGERPRINT_MISMATCH: {
    code: "E_FINGERPRINT_MISMATCH",
    title: "证书指纹不一致",
    action: "核对设备指纹",
    recovery: "停止连接，核对设备屏幕或管理页展示的指纹；不一致时不要继续。",
    retryable: false,
  },
  E_INSECURE_HTTP: {
    code: "E_INSECURE_HTTP",
    title: "仅支持 HTTP",
    action: "改用 HTTPS",
    recovery: "在设备端启用 HTTPS 并固定证书；HTTP-only 只允许用户显式开启。",
    retryable: false,
  },
  E_ROUTE_UNREACHABLE: {
    code: "E_ROUTE_UNREACHABLE",
    title: "路由不可达",
    action: "检查局域网/VPN",
    recovery: "确认 PC 与设备在同一网段或可信 VPN 内，再手动添加地址。",
    retryable: true,
  },
  E_DEVICE_OFFLINE: {
    code: "E_DEVICE_OFFLINE",
    title: "设备离线",
    action: "检查设备电源",
    recovery: "确认设备已开机、前台服务运行且网络恢复；稍后重试。",
    retryable: true,
  },
  E_CACHE_FULL: {
    code: "E_CACHE_FULL",
    title: "缓存已满",
    action: "释放缓存",
    recovery: "清理普通缓存；锁定事件与最近 24 小时数据受保护，不会被覆盖。",
    retryable: true,
  },
  E_TIMEOUT: {
    code: "E_TIMEOUT",
    title: "请求超时",
    action: "检查局域网后重试",
    recovery: "确认设备与 PC 网络稳定；连续超时按离线处理。",
    retryable: true,
  },
  E_INTERNAL: {
    code: "E_INTERNAL",
    title: "内部错误",
    action: "导出诊断包",
    recovery: "在设置页导出脱敏诊断包并附带最近操作，不要粘贴凭据。",
    retryable: true,
  },
  E_LINK_JITTER: { code: "E_LINK_JITTER", title: "链路波动", action: "靠近路由器或暂停大流量下载", recovery: "链路出现波动。可能是 Wi-Fi 信号弱或同网段下载占满带宽。请靠近路由器或暂停大流量下载。", retryable: true },
  E_RECONNECT_ATTEMPT: { code: "E_RECONNECT_ATTEMPT", title: "正在重连", action: "等待自动重试或立即重试", recovery: "连接中断，正在按 0.5/1/2/4/8 秒退避重连，满 10 次转 30 秒低频探测。", retryable: true },
  E_HEARTBEAT_STALE: { code: "E_HEARTBEAT_STALE", title: "采集疑似中断", action: "检查设备前台服务与省电策略", recovery: "链路可达但采集心跳已超过 60 秒未刷新；超过 180 秒将升级为错误并通知。请在设备端重新打开值守。", retryable: true },
  E_COND_THROTTLED: { code: "E_COND_THROTTLED", title: "降载运行", action: "接电或降温", recovery: "设备正在降载运行（低电量或高温）。接电或降温后可恢复原画质。", retryable: true },
  E_COND_HEAT_STOP: { code: "E_COND_HEAT_STOP", title: "热保护停止", action: "降温并保持充电", recovery: "设备因过热停止值守。请降温并保持充电，在设备端恢复。", retryable: true },
  E_COND_LOW_BATTERY_STOP: { code: "E_COND_LOW_BATTERY_STOP", title: "低电量停止", action: "接电后在设备端恢复", recovery: "设备因电量过低停止值守。请接电后在设备端恢复。", retryable: true },
  E_COND_PAUSED: { code: "E_COND_PAUSED", title: "已被 Owner 暂停", action: "在设备端恢复", recovery: "设备已被 Owner 暂停采集，恢复需在设备端本机确认。", retryable: false },
  E_COND_MASKED: { code: "E_COND_MASKED", title: "隐私遮罩中", action: "由设备端解除", recovery: "设备处于隐私遮罩状态，输出画面已整幅涂黑（黑帧），链路探测仍正常。", retryable: false },
  E_STORAGE_LOW: { code: "E_STORAGE_LOW", title: "存储将满", action: "清理设备存储", recovery: "设备存储将满（剩余不足 1024 MB），旧事件可能被淘汰。", retryable: true },
  E_RECOVERED: { code: "E_RECOVERED", title: "连接已恢复", action: "查看错过事件摘要", recovery: "连接已恢复，本次离线时长与错过事件数见详情与日志。", retryable: false },
  E_COND_TIME_LIMIT: { code: "E_COND_TIME_LIMIT", title: "达到限时", action: "在设备端调整限时设置", recovery: "设备已达到限时并自动停止值守。可在设备端调整或关闭限时设置。", retryable: true },
  E_AUTH_DENIED: { code: "E_AUTH_DENIED", title: "仅 Owner 可执行", action: "切换到 Owner 端操作", recovery: "403 业务拒绝不会使授权失效，也不停止自动重连；当前角色无权限。", retryable: false },
  E_DISCOVERED: { code: "E_DISCOVERED", title: "发现设备", action: "查看设备详情", recovery: "已通过 mDNS 发现设备。", retryable: false },
  E_PAIRED: { code: "E_PAIRED", title: "配对成功", action: "无需处理", recovery: "设备配对成功，令牌仅保存在本机安全存储。", retryable: false },
  E_PROBE_OK: { code: "E_PROBE_OK", title: "探测成功", action: "无需处理", recovery: "首次链路探测成功。", retryable: false },
  E_HEARTBEAT_OK: { code: "E_HEARTBEAT_OK", title: "心跳正常", action: "无需处理", recovery: "采集心跳正常。", retryable: false },
  E_LOW_FREQ: { code: "E_LOW_FREQ", title: "低频恢复探测", action: "等待每 30 秒后台恢复", recovery: "自动重试已满 10 次仍未成功，保持离线并改为每 30 秒探测一次。", retryable: true },
  E_MISSED_SYNC: { code: "E_MISSED_SYNC", title: "同步错过事件", action: "查看错过事件摘要", recovery: "重连后已增量拉取离线期间新增事件。", retryable: false },
  E_MANUAL_RETRY: { code: "E_MANUAL_RETRY", title: "手动立即重试", action: "等待探测结果", recovery: "已跳过等待倒计时立即发起探测。", retryable: false },
  E_STATE_SYNC: { code: "E_STATE_SYNC", title: "工况同步", action: "查看设备详情", recovery: "设备工况字段已同步。", retryable: false },
  E_STREAM: { code: "E_STREAM", title: "直播流状态", action: "查看设备详情", recovery: "直播流状态已更新。", retryable: true },
};

export function stateAction(state: UnifiedState): string {
  return STATE_ACTIONS[state].action;
}

export function stateLabel(state: UnifiedState): string {
  return STATE_ACTIONS[state].label;
}

export function describeError(code: string | undefined | null): ErrorDescriptor {
  if (!code) {
    return {
      code: "E_UNKNOWN",
      title: "未提供错误码",
      action: "重试并查看事件中心",
      recovery: "先重试一次；仍失败时导出脱敏诊断包。",
      retryable: true,
    };
  }
  return (
    ERROR_CATALOG[code] ?? {
      code,
      title: "未登记错误码",
      action: "导出诊断包",
      recovery: "保留错误码与发生时间，导出脱敏诊断包以便排查。",
      retryable: false,
    }
  );
}

export function errorText(code: string | undefined | null): string {
  const descriptor = describeError(code);
  return `${descriptor.code} · ${descriptor.title}：${descriptor.action}。${descriptor.recovery}`;
}
