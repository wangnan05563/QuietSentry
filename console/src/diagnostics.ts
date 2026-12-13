import type { DeviceState } from "./types";

export interface DiagnosticDevice {
  name: string;
  host: string;
  state: DeviceState;
  securityMode: "https-pinned" | "http-only";
  role: string;
  /** 是否用户真实配对的设备；演示样例不计入托管数。 */
  real?: boolean;
}

export interface DiagnosticInput {
  appVersion: string;
  platform: string;
  webview: string;
  devices: DiagnosticDevice[];
  eventCount: number;
  auditCount: number;
  recentErrors: string[];
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(pairing|pair|配对码|token|authorization|bearer|password|secret)\s*[:=]\s*\S+/gi, "$1=[已脱敏]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [已脱敏]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[已脱敏摘要]"],
];

export function redactText(value: string): string {
  let output = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

export function maskHost(host: string): string {
  const trimmed = host.trim();
  if (!trimmed) return "未配置";
  const ipv4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(trimmed);
  if (ipv4) return `${ipv4[1]}.x`;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    if (url.username || url.password) return `${url.protocol}//[已脱敏]@${url.hostname}`;
    return url.hostname || trimmed;
  } catch {
    return trimmed.replace(/\/\/[^/@]+@/, "//[已脱敏]@");
  }
}

export function buildDiagnosticBundle(input: DiagnosticInput): string {
  const deviceLines = input.devices.map((device) =>
    [
      `- ${redactText(device.name)}`,
      `  - 地址：${maskHost(device.host)}`,
      `  - 状态：${device.state}`,
      `  - 安全模式：${device.securityMode}`,
      `  - 角色：${device.role}`,
    ].join("\n"),
  );
  const errors = input.recentErrors.length
    ? input.recentErrors.map((code) => `- ${redactText(code)}`).join("\n")
    : "- 无最近错误";
  return [
    "# QuietSentry Console 脱敏诊断包",
    "",
    "## 应用",
    `- 版本：${redactText(input.appVersion)}`,
    `- 平台：${redactText(input.platform)}`,
    `- WebView：${redactText(input.webview)}`,
    "- 设备协议版本：QuietSentry-Android / HTTPS + MJPEG",
    "",
    "## 连接状态",
    deviceLines.length ? deviceLines.join("\n") : "- 暂无设备",
    "",
    "## 最近错误码",
    errors,
    "",
    "## 计数",
    // 与界面口径一致：演示/示例设备不是用户托管的真机，混进来会让"设备数"看起来翻倍。
    `- 设备：托管 ${input.devices.filter((device) => device.real).length} / 展示 ${input.devices.filter((device) => !device.real).length}`,
    `- 事件：${input.eventCount}`,
    `- 审计条目：${input.auditCount}`,
    "",
    "## 默认排除",
    "- 凭据、配对码、令牌、私钥、证书私钥：未读取，未包含。",
    "- 媒体文件、快照、录像、帧数据：未包含。",
    "- 账号密码、Cookie、浏览器存储：未包含。",
  ].join("\n");
}
