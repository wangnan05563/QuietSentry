import { scanFrameLeak, scanQuerySecrets } from "./monitor/frameVault";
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
  // NFR-PCM-S10：`?token=` / `&token=` / 配对码查询串先单独脱敏，保留其后参数（如 &quality=）。
  [/([?&](?:token|access_token|pairing|pairingCode|pairCode)=)(?!\[已脱敏\])[^&#\s"']+/gi, "$1[已脱敏]"],
  [
    /(?<![A-Za-z0-9_])(pairing|pairingCode|pairCode|pair|access_token|token|authorization|bearer|password|secret|配对码)\s*[:=]\s*(?!\[已脱敏\])[^&#\s"']+/gi,
    "$1=[已脱敏]",
  ],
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

/** 日志与导出二次扫描命中的敏感规则（NFR-PCM-S4 / NFR-PCM-S10）。 */
export function scanResidualSecrets(text: string): string[] {
  return [...scanQuerySecrets(text).map((hit) => hit.rule), ...scanFrameLeak(text).map((hit) => hit.rule)];
}

/** 导出前二次扫描命中即中止：不产出任何文件（NFR-PCM-S4「命中敏感模式即中止并提示」）。 */
export class DiagnosticExportBlockedError extends Error {
  readonly hits: string[];

  constructor(hits: string[]) {
    super(`诊断包导出被中止：脱敏后仍命中 ${hits.join(", ")}`);
    this.name = "DiagnosticExportBlockedError";
    this.hits = hits;
  }
}

export interface DiagnosticExportInput extends DiagnosticInput {
  /** 最近日志行（导出前逐行脱敏）。 */
  logs?: string[];
  /** 最近探测样本（仅数值，不含帧）。 */
  samples?: Array<{ t: number; ok: boolean; rttMs: number | null }>;
}

/**
 * 导出诊断包（Markdown 或同名 JSON）：先脱敏，再二次扫描；
 * 命中帧数据或敏感串一律抛 `DiagnosticExportBlockedError`，不产出内容。
 */
export function exportDiagnosticBundle(input: DiagnosticExportInput, format: "markdown" | "json" = "markdown"): string {
  const markdown = buildDiagnosticBundle(input);
  const logs = (input.logs ?? []).map((line) => redactText(line));
  const samples = input.samples ?? [];
  const logSection = logs.length ? `\n\n## 最近日志（已脱敏）\n${logs.map((line) => `- ${line}`).join("\n")}` : "";
  const sampleSection = samples.length
    ? `\n\n## 最近探测样本\n${samples
        .map((sample) => `- t=${sample.t} ok=${sample.ok} rttMs=${sample.rttMs === null ? "null" : sample.rttMs}`)
        .join("\n")}`
    : "";
  const body = `${markdown}${logSection}${sampleSection}`;

  const hits = scanResidualSecrets(body);
  if (hits.length > 0) throw new DiagnosticExportBlockedError(hits);

  if (format === "json") {
    return JSON.stringify(
      {
        header: "已脱敏",
        bundle: body,
        logs,
        samples,
        containsFrameData: false,
      },
      null,
      2,
    );
  }
  return body;
}
