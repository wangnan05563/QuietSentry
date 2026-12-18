import { scanFrameLeak, scanQuerySecrets } from "./monitor/frameVault";
import { assertLocalOnlyContent } from "./monitor/localBoundary";
import type { DeviceState } from "./types";
import type { LinkSample } from "./monitor/linkMetrics";

export interface DiagnosticDevice {
  name: string;
  host: string;
  state: DeviceState;
  securityMode: "https-pinned" | "http-only";
  role: string;
  /** 是否用户真实配对的设备；演示样例不计入托管数。 */
  real?: boolean;
}

export interface DiagnosticPcCamera {
  nodeRunning: boolean;
  cameraOn: boolean;
  paused: boolean;
  masked: boolean;
  mdnsName: string;
  httpPort: number;
  httpsPort: number;
  watching: number;
  maxViewers: number;
  grants: number;
  identityFingerprint: string;
  tlsFingerprint: string;
  lastError: string | null;
  /** 最近的 CAMERA 类别日志（脱敏后最多 50 条，不含媒体画面）。 */
  recentLogs?: string[];
}

export interface DiagnosticInput {
  appVersion: string;
  platform: string;
  webview: string;
  devices: DiagnosticDevice[];
  eventCount: number;
  auditCount: number;
  recentErrors: string[];
  /** 最近日志（导出前脱敏，最多保留最近 DIAG_LOG_LIMIT 条）。 */
  logs?: string[];
  /** 链路采样样本（不含任何凭据，最多保留最近 DIAG_SAMPLE_LIMIT 条）。 */
  samples?: LinkSample[];
  /** 本机 PC 摄像头节点摘要（PRD PCM-FR-18~22）。 */
  pcCamera?: DiagnosticPcCamera | null;
}

export const DIAG_LOG_LIMIT = 500;
export const DIAG_SAMPLE_LIMIT = 180;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // NFR-PCM-S10：`?token=` / `&token=` / 配对码查询串先单独脱敏，保留其后参数（如 &quality=）。
  [/([?&](?:token|access_token|pairing|pairingCode|pairCode|recoveryCode|invite|inviteCode)=)(?!\[已脱敏\])[^&#\s"']+/gi, "$1[已脱敏]"],
  [
    /(?<![A-Za-z0-9_])(pairing|pairingCode|pairCode|recoveryCode|recovery_code|invite|inviteCode|pair|token|authorization|bearer|password|secret|配对码|恢复码|邀请码)\s*[:=：]\s*(?!\[已脱敏\])[^&#\s"']+/gi,
    "$1=[已脱敏]",
  ],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [已脱敏]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[已脱敏摘要]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[已脱敏密钥]"],
];

/** 二次扫描规则：命中即中止导出（导出前对最终文本再扫一遍）。 */
const RESIDUAL_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "credential-assignment", pattern: /\b(pairing|pair|pairCode|pairingCode|pairing_code|recoveryCode|recovery_code|invite|inviteCode|token|access_token|authorization|password|secret)\s*[:=]\s*(?!\[已脱敏)/i },
  { name: "cn-pairing-code", pattern: /(配对码|恢复码|邀请码)\s*[:=：]\s*(?!\[已脱敏)/ },
  { name: "bearer-header", pattern: /\bBearer\s+(?!\[已脱敏)[A-Za-z0-9._~+/=-]{6,}/i },
  { name: "api-key", pattern: /\bsk-[A-Za-z0-9_-]{8,}/ },
  { name: "query-token", pattern: /[?&](token|access_token|pairing|pairCode|pairingCode|recoveryCode|invite|inviteCode)=(?!\[已脱敏)[^&\s#]+/i },
  { name: "long-hex", pattern: /\b[A-Fa-f0-9]{32,}\b/ },
];

/** 导出前二次扫描命中即中止：不产出任何内容（NFR-PCM-S4「命中敏感模式即中止并提示」/ NFR-PCM-S10 帧隔离）。 */
export class DiagnosticExportBlockedError extends Error {
  readonly violations: string[];
  /** 兼容别名：与 `violations` 同源。 */
  readonly hits: string[];

  constructor(violations: string[]) {
    super(`诊断包导出被中止：二次扫描发现未脱敏敏感信息（${violations.join(", ")}）`);
    this.name = "DiagnosticExportBlockedError";
    this.violations = violations;
    this.hits = violations;
  }
}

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

/**
 * 导出前二次扫描：返回命中的规则名列表（空数组=通过）。
 *
 * 同时覆盖模式规则（凭据赋值 / Bearer / 密钥 / 查询串令牌 / 长摘要）与帧数据泄漏扫描
 * （`data:image`、JPEG/PNG/BMP base64 前缀、帧分隔符），以及 frameVault 的查询串敏感扫描。
 * - `scanResidualSecrets(text)`：单参形式，前缀为空；
 * - `scanResidualSecrets(source, content)`：两参形式，命中项带 `source:` 前缀便于定位。
 */
export function scanResidualSecrets(text: string): string[];
export function scanResidualSecrets(source: string, content: string): string[];
export function scanResidualSecrets(sourceOrText: string, content?: string): string[] {
  const hasContent = typeof content === "string";
  const text = hasContent ? content : sourceOrText;
  const prefix = hasContent ? `${sourceOrText}:` : "";
  const hits: string[] = [];
  if (!text) return hits;
  for (const rule of RESIDUAL_PATTERNS) {
    if (rule.pattern.test(text)) hits.push(`${prefix}${rule.name}`);
  }
  for (const hit of scanFrameLeak(text)) hits.push(`${prefix}${hit.rule}`);
  for (const hit of scanQuerySecrets(text)) hits.push(`${prefix}frame-vault:${hit.rule}`);
  return hits;
}

function normalizeLogs(logs: string[] | undefined): string[] {
  if (!logs || logs.length === 0) return [];
  return logs.slice(-DIAG_LOG_LIMIT).map((line) => redactText(String(line)));
}

function normalizeSamples(samples: LinkSample[] | undefined): LinkSample[] {
  if (!samples || samples.length === 0) return [];
  return samples.slice(-DIAG_SAMPLE_LIMIT).map((sample) => ({
    ts: sample.ts,
    ok: Boolean(sample.ok),
    rttMs: typeof sample.rttMs === "number" && Number.isFinite(sample.rttMs) ? Math.round(sample.rttMs) : null,
    ...(typeof sample.bitrateKbps === "number" && Number.isFinite(sample.bitrateKbps)
      ? { bitrateKbps: Math.round(sample.bitrateKbps) }
      : {}),
    ...(typeof sample.heartbeatAt === "number" && Number.isFinite(sample.heartbeatAt) ? { heartbeatAt: sample.heartbeatAt } : {}),
  }));
}

function buildMarkdown(input: DiagnosticInput, logs: string[], samples: LinkSample[]): string {
  const deviceLines = input.devices.map((device) =>
    [
      `- ${redactText(device.name)}`,
      `  - 地址：${maskHost(device.host)}`,
      `  - 状态：${device.state}`,
      `  - 安全模式：${device.securityMode}`,
      `  - 角色：${redactText(device.role)}`,
    ].join("\n"),
  );
  const errors = input.recentErrors.length
    ? input.recentErrors.map((code) => `- ${redactText(code)}`).join("\n")
    : "- 无最近错误";
  const logLines = logs.length ? logs.map((line) => `- ${line.replace(/\r?\n/g, " ⏎ ")}`).join("\n") : "- 无最近日志";
  const sampleLines = samples.length
    ? ["| 时间戳 | 成功 | RTT(ms) | 码率(kbps) | 心跳时间 |", "| --- | --- | --- | --- | --- |"]
        .concat(
          samples.map(
            (s) =>
              `| ${s.ts} | ${s.ok ? "是" : "否"} | ${s.rttMs ?? "-"} | ${s.bitrateKbps ?? "-"} | ${s.heartbeatAt ?? "-"} |`,
          ),
        )
        .join("\n")
    : "- 无链路采样";
  const pcCameraLines = input.pcCamera
    ? [
        `- 节点：${input.pcCamera.nodeRunning ? "运行中" : "已停止"}`,
        `- 本机摄像头：${input.pcCamera.cameraOn ? (input.pcCamera.paused ? "已暂停" : input.pcCamera.masked ? "遮罩中" : "采集中") : "未开启"}`,
        `- 监听：HTTP ${input.pcCamera.httpPort} / HTTPS ${input.pcCamera.httpsPort}`,
        `- mDNS：${redactText(input.pcCamera.mdnsName)}`,
        `- 观看：${input.pcCamera.watching}/${input.pcCamera.maxViewers} · 已授权身份 ${input.pcCamera.grants}`,
        `- 配对身份指纹：${redactText(input.pcCamera.identityFingerprint.slice(0, 17))}`,
        `- TLS 证书指纹：${redactText(input.pcCamera.tlsFingerprint.slice(0, 17))}`,
        `- 最近错误：${input.pcCamera.lastError ? redactText(input.pcCamera.lastError) : "无"}`,
        "- 最近 CAMERA 日志（最多 50 条，已脱敏）：",
        ...(input.pcCamera.recentLogs && input.pcCamera.recentLogs.length > 0
          ? input.pcCamera.recentLogs
              .slice(-50)
              .map((line) => `  - ${redactText(String(line)).replace(/\r?\n/g, " ⏎ ")}`)
          : ["  - 无最近 CAMERA 日志"]),
      ]
    : ["- 未获取到 PC 摄像头节点摘要"];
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
    "## PC 摄像头节点",
    pcCameraLines.join("\n"),
    "",
    "## 最近错误码",
    errors,
    "",
    "## 最近日志（最多 500 条，已脱敏）",
    logLines,
    "",
    "## 链路采样（最多 180 条）",
    sampleLines,
    "",
    "## 计数",
    // 与界面口径一致：演示/示例设备不是用户托管的真机，混进来会让"设备数"看起来翻倍。
    `- 设备：托管 ${input.devices.filter((device) => device.real).length} / 展示 ${input.devices.filter((device) => !device.real).length}`,
    `- 事件：${input.eventCount}`,
    `- 审计条目：${input.auditCount}`,
    `- 日志：${logs.length}（上限 ${DIAG_LOG_LIMIT}）`,
    `- 采样：${samples.length}（上限 ${DIAG_SAMPLE_LIMIT}）`,
    "",
    "## 默认排除",
    "- 凭据、配对码、令牌、私钥、证书私钥：未读取，未包含。",
    "- 媒体文件、快照、录像、帧数据：未包含。",
    "- 账号密码、Cookie、浏览器存储：未包含。",
  ].join("\n");
}

function buildJson(input: DiagnosticInput, logs: string[], samples: LinkSample[]): string {
  return JSON.stringify(
    {
      schema: "quietsentry-diagnostics/1",
      header: "已脱敏",
      containsFrameData: false,
      app: {
        version: redactText(input.appVersion),
        platform: redactText(input.platform),
        webview: redactText(input.webview),
      },
      devices: input.devices.map((device) => ({
        name: redactText(device.name),
        host: maskHost(device.host),
        state: device.state,
        securityMode: device.securityMode,
        role: redactText(device.role),
      })),
      errors: input.recentErrors.map((code) => redactText(code)),
      pcCamera: input.pcCamera
        ? {
            nodeRunning: input.pcCamera.nodeRunning,
            cameraOn: input.pcCamera.cameraOn,
            paused: input.pcCamera.paused,
            masked: input.pcCamera.masked,
            mdnsName: redactText(input.pcCamera.mdnsName),
            httpPort: input.pcCamera.httpPort,
            httpsPort: input.pcCamera.httpsPort,
            watching: input.pcCamera.watching,
            maxViewers: input.pcCamera.maxViewers,
            grants: input.pcCamera.grants,
            identityFingerprint: redactText(input.pcCamera.identityFingerprint.slice(0, 17)),
            tlsFingerprint: redactText(input.pcCamera.tlsFingerprint.slice(0, 17)),
            lastError: input.pcCamera.lastError ? redactText(input.pcCamera.lastError) : null,
            recentLogs: (input.pcCamera.recentLogs ?? []).slice(-50).map((line) => redactText(String(line))),
          }
        : null,
      logs,
      samples,
      counts: {
        managedDevices: input.devices.filter((device) => device.real).length,
        demoDevices: input.devices.filter((device) => !device.real).length,
        events: input.eventCount,
        audits: input.auditCount,
        logs: logs.length,
        samples: samples.length,
      },
    },
    null,
    2,
  );
}

/** 兼容旧调用：生成脱敏 Markdown 诊断包（含日志/采样上限）。 */
export function buildDiagnosticBundle(input: DiagnosticInput): string {
  return buildMarkdown(input, normalizeLogs(input.logs), normalizeSamples(input.samples));
}

export interface DiagnosticExportResult {
  format: "markdown" | "json";
  content: string;
  logCount: number;
  sampleCount: number;
  bytes: number;
  residualHits: string[];
}

/**
 * 导出诊断包（NFR-PCM-S4 / NFR-PCM-08 / NFR-PCM-S10）：
 * 截取最近 500 条日志 + 180 条采样 → 脱敏 → 生成 Markdown/JSON → 导出前二次扫描
 * （模式规则 + 帧数据泄漏扫描 + frameVault 敏感扫描），任一命中立即抛出
 * `DiagnosticExportBlockedError` 中止导出，不产出任何内容。
 */
export function exportDiagnosticBundle(input: DiagnosticInput, format: "markdown" | "json" = "markdown"): DiagnosticExportResult {
  const logs = normalizeLogs(input.logs);
  const samples = normalizeSamples(input.samples);
  // NFR-PCM-S1：本地产物只允许局域网/本机直连地址，发现公网 URL 立即中止导出。
  assertLocalOnlyContent({ devices: input.devices, recentErrors: input.recentErrors, logs, samples, pcCamera: input.pcCamera });
  const content = format === "json" ? buildJson(input, logs, samples) : buildMarkdown(input, logs, samples);
  const residualHits = scanResidualSecrets(`diagnostics-${format}`, content);
  if (residualHits.length > 0) throw new DiagnosticExportBlockedError(residualHits);
  return {
    format,
    content,
    logCount: logs.length,
    sampleCount: samples.length,
    bytes: new TextEncoder().encode(content).length,
    residualHits,
  };
}