export type PrivacyState = "normal" | "masked" | "unknown";

export interface DevicePrivacyStatus {
  state: PrivacyState;
  paused: boolean;
  running: boolean;
  note: string;
}

/** 设备 /api/status 的遮罩/暂停字段解析；字段缺失视为 unknown，不猜正常。 */
export function parsePrivacyStatus(body: string): DevicePrivacyStatus {
  try {
    const value = JSON.parse(body) as { masked?: unknown; paused?: unknown; running?: unknown };
    const masked = value.masked;
    if (masked === true) {
      return { state: "masked", paused: value.paused === true, running: value.running !== false, note: "设备端遮罩开启，画面可能为黑屏，不是连接故障。" };
    }
    if (masked === false) {
      return { state: "normal", paused: value.paused === true, running: value.running !== false, note: "设备端未开启隐私遮罩。" };
    }
    return { state: "unknown", paused: value.paused === true, running: value.running !== false, note: "设备未返回遮罩字段，不能推断正常。" };
  } catch {
    return { state: "unknown", paused: false, running: false, note: "设备状态不可读，遮罩状态未知。" };
  }
}

export function privacyBadge(state: PrivacyState): { label: string; tone: string } {
  if (state === "masked") return { label: "隐私遮罩", tone: "warn" };
  if (state === "normal") return { label: "无遮罩", tone: "ok" };
  return { label: "遮罩未知", tone: "off" };
}
