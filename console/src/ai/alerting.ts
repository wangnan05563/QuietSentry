import type { QuietHours } from "./alertPolicy";
import type { KeyValueStorage } from "./persistence";
import { defaultAiStorage } from "./persistence";
import type { Observation, SceneRule, Severity } from "./types";

export const AI_ALERT_PREFS_STORAGE_KEY = "quietsentry.ai.alertPrefs.v1";

export type AlertRole = "Owner" | "Member" | "Guest";

export interface AiAlertPreferences {
  /** 接收 AI 告警（系统通知 + 应用内告警条）；关闭后仍记录观察。 */
  enabled: boolean;
  /** 最低推送级别：watch（默认）或 urgent。 */
  minSeverity: Exclude<Severity, "info">;
  /** urgent 告警提示音（可关闭）。 */
  soundEnabled: boolean;
  /** 免打扰时段：只压制 watch，urgent 仍推送（AI-FR-07）。 */
  quietHours?: QuietHours;
}

export const DEFAULT_AI_ALERT_PREFS: AiAlertPreferences = {
  enabled: true,
  minSeverity: "watch",
  soundEnabled: true,
};

const SEVERITY_RANK: Record<Severity, number> = { info: 0, watch: 1, urgent: 2 };

function validQuietHours(value: unknown): QuietHours | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as { start?: unknown; end?: unknown };
  const hhmm = /^([01]?\d|2[0-3]):[0-5]\d$/;
  if (typeof candidate.start !== "string" || typeof candidate.end !== "string") return undefined;
  if (!hhmm.test(candidate.start) || !hhmm.test(candidate.end)) return undefined;
  return { start: candidate.start, end: candidate.end };
}

export function parseAlertPreferences(raw: string | null): AiAlertPreferences {
  if (!raw) return { ...DEFAULT_AI_ALERT_PREFS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_AI_ALERT_PREFS };
    const value = parsed as Partial<AiAlertPreferences>;
    return {
      enabled: value.enabled !== false,
      minSeverity: value.minSeverity === "urgent" ? "urgent" : "watch",
      soundEnabled: value.soundEnabled !== false,
      quietHours: validQuietHours(value.quietHours),
    };
  } catch {
    return { ...DEFAULT_AI_ALERT_PREFS };
  }
}

export function loadAlertPreferences(storage: KeyValueStorage | undefined = defaultAiStorage()): AiAlertPreferences {
  if (!storage) return { ...DEFAULT_AI_ALERT_PREFS };
  try {
    return parseAlertPreferences(storage.getItem(AI_ALERT_PREFS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_AI_ALERT_PREFS };
  }
}

export function saveAlertPreferences(
  prefs: AiAlertPreferences,
  storage: KeyValueStorage | undefined = defaultAiStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(AI_ALERT_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 存储不可用时仅保留内存态。
  }
}

/** 置信度带：高 ≥ 0.85、中 ≥ 0.65、低 < 0.65；uncertain 单独标注。 */
export function confidenceBand(confidence: number, uncertain = false): "不确定" | "高" | "中" | "低" {
  if (uncertain) return "不确定";
  if (confidence >= 0.85) return "高";
  if (confidence >= 0.65) return "中";
  return "低";
}

export function severityLabel(severity: Severity): string {
  if (severity === "urgent") return "紧急";
  if (severity === "watch") return "关注";
  return "信息";
}

export interface AlertAction {
  id: "view" | "false_positive";
  label: string;
}

export interface AlertPayload {
  observationId: string;
  eventId: string;
  sceneId: string;
  sceneName: string;
  deviceName: string;
  title: string;
  body: string;
  severity: Severity;
  confidenceBand: string;
  /** 应用内告警条使用的证据缩略图（本地事件快照，不上传）。 */
  thumbnailDataUrl?: string;
  actions: AlertAction[];
  /** 是否需要提示音（仅 urgent 且用户未关闭声音）。 */
  playSound: boolean;
}

/** 构造 AI-FR-07 告警内容：设备、场景、一句原因、置信度带、证据缩略图与查看/误报动作。 */
export function buildAlertPayload(
  observation: Observation,
  scene: SceneRule,
  options: { deviceName?: string; thumbnailDataUrl?: string; soundEnabled?: boolean } = {},
): AlertPayload {
  const deviceName = options.deviceName?.trim() || "未知设备";
  const band = confidenceBand(observation.confidence, observation.uncertain);
  const reason = observation.summary.trim() || "模型未给出原因";
  const title = `AI ${severityLabel(observation.severity)}告警 · ${scene.name}`;
  const body = `设备：${deviceName}｜场景：${scene.name}｜原因：${reason}｜置信度：${band}（${Math.round(
    observation.confidence * 100,
  )}%）｜证据见应用内告警`;
  return {
    observationId: observation.id,
    eventId: observation.eventId,
    sceneId: observation.sceneId,
    sceneName: scene.name,
    deviceName,
    title,
    body,
    severity: observation.severity,
    confidenceBand: band,
    thumbnailDataUrl: options.thumbnailDataUrl,
    actions: [
      { id: "view", label: "查看" },
      { id: "false_positive", label: "误报" },
    ],
    playSound: observation.severity === "urgent" && options.soundEnabled !== false,
  };
}

/** 角色 / 偏好判定：Guest 永不接收 AI 告警；Member 可自选最低级别；关闭后不推送。 */
export function canReceiveAlert(
  role: AlertRole,
  prefs: AiAlertPreferences,
  observation: Pick<Observation, "severity" | "uncertain">,
): { allowed: boolean; reason: string } {
  if (role === "Guest") return { allowed: false, reason: "Guest 不接收 AI 告警" };
  if (!prefs.enabled) return { allowed: false, reason: "用户已关闭 AI 告警推送" };
  if (observation.uncertain) return { allowed: false, reason: "uncertain 不告警" };
  if (SEVERITY_RANK[observation.severity] < SEVERITY_RANK[prefs.minSeverity]) {
    return { allowed: false, reason: `低于所选最低级别（${severityLabel(prefs.minSeverity)}）` };
  }
  return { allowed: true, reason: "允许推送" };
}

export interface AlertDeliveryDeps {
  role: AlertRole;
  prefs: AiAlertPreferences;
  /** 系统通知总开关（设置页 Windows 本地通知）。 */
  systemNotificationEnabled: boolean;
  notify: (title: string, body: string) => Promise<{ shown: boolean; reason: string }>;
  onSound?: () => void;
}

export interface AlertDeliveryResult {
  delivered: boolean;
  reason: string;
  systemShown: boolean;
  soundPlayed: boolean;
  payload?: AlertPayload;
}

/** 完整投递：角色/级别过滤 → 系统通知 → urgent 声音。任何失败都回退应用内告警条，不丢告警。 */
export async function deliverAiAlert(
  observation: Observation,
  scene: SceneRule,
  payloadOptions: { deviceName?: string; thumbnailDataUrl?: string },
  deps: AlertDeliveryDeps,
): Promise<AlertDeliveryResult> {
  const allowed = canReceiveAlert(deps.role, deps.prefs, observation);
  if (!allowed.allowed) return { delivered: false, reason: allowed.reason, systemShown: false, soundPlayed: false };
  const payload = buildAlertPayload(observation, scene, {
    ...payloadOptions,
    soundEnabled: deps.prefs.soundEnabled,
  });
  let systemShown = false;
  let reason = "应用内告警";
  try {
    const result = await deps.notify(payload.title, payload.body);
    systemShown = result.shown;
    reason = result.shown ? "系统通知已发送" : `应用内告警（${result.reason}）`;
  } catch {
    reason = "应用内告警（系统通知调用失败）";
  }
  let soundPlayed = false;
  if (payload.playSound && typeof deps.onSound === "function") {
    try {
      deps.onSound();
      soundPlayed = true;
    } catch {
      soundPlayed = false;
    }
  }
  return { delivered: true, reason, systemShown, soundPlayed, payload };
}

let alertAudioContext: AudioContext | undefined;

/** urgent 提示音：短促双音（WebAudio），设备/浏览器不支持时静默跳过。 */
export function playAlertTone(): boolean {
  try {
    const Ctor =
      typeof AudioContext !== "undefined"
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return false;
    alertAudioContext = alertAudioContext ?? new Ctor();
    const ctx = alertAudioContext;
    const now = ctx.currentTime;
    for (const [offset, frequency] of [
      [0, 880],
      [0.18, 1040],
    ] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.15);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.16);
    }
    return true;
  } catch {
    return false;
  }
}