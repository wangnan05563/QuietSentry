export type UnifiedState =
  | "unknown"
  | "discovering"
  | "unpaired"
  | "online"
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
  online: { label: "在线", action: "无需处理" },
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
