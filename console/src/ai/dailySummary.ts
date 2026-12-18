import type { KeyValueStorage } from "./persistence";
import { defaultAiStorage } from "./persistence";
import type { AiFeedback, Observation } from "./types";

export const DAILY_SUMMARY_PREFS_KEY = "quietsentry.ai.dailySummary.v1";
export const DAILY_SUMMARY_LAST_KEY = "quietsentry.ai.dailySummary.lastRun.v1";
export const DAILY_SUMMARY_DISMISSED_KEY = "quietsentry.ai.dailySummary.dismissed.v1";

export const DEFAULT_DAILY_SUMMARY_PREFS: DailySummaryPrefs = {
  enabled: true,
  time: "20:00",
};

export interface DailySummaryPrefs {
  /** 是否启用按设定时间生成每日摘要；关闭后不自动生成，仍可手动生成。 */
  enabled: boolean;
  /** 本地时间 HH:MM，默认 20:00。 */
  time: string;
}

export interface DailySummaryEventInput {
  id: string | number;
  occurredAtMs?: number;
  occurredAt?: string;
  deviceId?: string | number;
}

export interface DailySummaryDeviceInput {
  id: string | number;
  name?: string;
  state: string;
}

export interface DailySummarySceneInput {
  sceneId: string;
  name?: string;
}

export interface DailySummaryEvidence {
  observationId: string;
  eventId: string;
  frameCount: number;
  /** 可直接展示的本地缩略图（data:/http），没有证据帧时为空。 */
  thumbnailDataUrl?: string;
  /** 非内联帧引用（路径/URL），不含原始帧内容，方便回查。 */
  frameRefs: string[];
}

export interface DailySummaryItem {
  observationId: string;
  eventId: string;
  sceneId: string;
  severity: "info" | "watch" | "urgent";
  uncertain: boolean;
  occurredAt: number;
  /** 本地模板生成的中性描述，不使用模型自由文本、不排名家人、不评价孩子。 */
  text: string;
  evidence: DailySummaryEvidence;
}

export interface DailySummary {
  date: string;
  generatedAt: number;
  /** 只在本机统计与拼装，不触发任何云端模型调用。 */
  localOnly: true;
  eventCount: number;
  aiConfirmed: number;
  aiUncertain: number;
  falsePositive: number;
  deviceHealth: {
    total: number;
    online: number;
    offline: number;
    attention: number;
    offlineNames: string[];
  };
  topItems: DailySummaryItem[];
  text: string;
}

export interface DailySummaryInput {
  now: number;
  events: DailySummaryEventInput[];
  observations: Observation[];
  feedback: AiFeedback[];
  scenes?: DailySummarySceneInput[];
  devices?: DailySummaryDeviceInput[];
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function normalizeSummaryTime(time: unknown): string {
  if (typeof time === "string" && TIME_RE.test(time)) return time;
  return DEFAULT_DAILY_SUMMARY_PREFS.time;
}

export function localDayKey(at: number): string {
  const d = new Date(at);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function storageOr(storage?: KeyValueStorage): KeyValueStorage | undefined {
  return storage ?? defaultAiStorage();
}

export function loadDailySummaryPrefs(storage?: KeyValueStorage): DailySummaryPrefs {
  try {
    const raw = storageOr(storage)?.getItem(DAILY_SUMMARY_PREFS_KEY);
    if (!raw) return { ...DEFAULT_DAILY_SUMMARY_PREFS };
    const parsed = JSON.parse(raw) as Partial<DailySummaryPrefs> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_DAILY_SUMMARY_PREFS };
    return {
      enabled: parsed.enabled !== false,
      time: normalizeSummaryTime(parsed.time),
    };
  } catch {
    return { ...DEFAULT_DAILY_SUMMARY_PREFS };
  }
}

export function saveDailySummaryPrefs(prefs: DailySummaryPrefs, storage?: KeyValueStorage): void {
  try {
    storageOr(storage)?.setItem(
      DAILY_SUMMARY_PREFS_KEY,
      JSON.stringify({ enabled: prefs.enabled, time: normalizeSummaryTime(prefs.time) }),
    );
  } catch {
    // 存储不可用时不阻断主流程。
  }
}

export function loadLastSummaryDate(storage?: KeyValueStorage): string | null {
  try {
    return storageOr(storage)?.getItem(DAILY_SUMMARY_LAST_KEY) ?? null;
  } catch {
    return null;
  }
}

export function saveLastSummaryDate(date: string, storage?: KeyValueStorage): void {
  try {
    storageOr(storage)?.setItem(DAILY_SUMMARY_LAST_KEY, date);
  } catch {
    // ignore
  }
}

export function loadDismissedSummaryDate(storage?: KeyValueStorage): string | null {
  try {
    return storageOr(storage)?.getItem(DAILY_SUMMARY_DISMISSED_KEY) ?? null;
  } catch {
    return null;
  }
}

export function saveDismissedSummaryDate(date: string | null, storage?: KeyValueStorage): void {
  try {
    const store = storageOr(storage);
    if (!store) return;
    if (date) store.setItem(DAILY_SUMMARY_DISMISSED_KEY, date);
    else store.removeItem(DAILY_SUMMARY_DISMISSED_KEY);
  } catch {
    // ignore
  }
}

/** 是否到了设定时间且今天尚未自动生成。 */
export function shouldGenerateScheduledSummary(
  now: number,
  prefs: DailySummaryPrefs,
  lastRunDate: string | null,
): boolean {
  if (!prefs.enabled) return false;
  const date = localDayKey(now);
  if (lastRunDate === date) return false;
  const [hh, mm] = normalizeSummaryTime(prefs.time).split(":").map(Number);
  const d = new Date(now);
  const minutesNow = d.getHours() * 60 + d.getMinutes();
  return minutesNow >= hh * 60 + mm;
}

function eventTimestamp(event: DailySummaryEventInput): number | null {
  if (typeof event.occurredAtMs === "number" && Number.isFinite(event.occurredAtMs)) {
    return event.occurredAtMs;
  }
  if (typeof event.occurredAt === "string" && event.occurredAt.trim()) {
    const parsed = Date.parse(event.occurredAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function severityRank(severity: Observation["severity"]): number {
  if (severity === "urgent") return 3;
  if (severity === "watch") return 2;
  return 1;
}

function severityLabel(severity: Observation["severity"]): string {
  if (severity === "urgent") return "紧急";
  if (severity === "watch") return "关注";
  return "记录";
}

function isImageRef(ref: string): boolean {
  return ref.startsWith("data:image/") || /^https?:\/\//.test(ref);
}

function buildItem(observation: Observation): DailySummaryItem {
  const rawFrames: unknown[] = Array.isArray(observation.evidenceFrames)
    ? observation.evidenceFrames
    : [];
  const frameCount = rawFrames.length;
  const refs = rawFrames
    .map((frame) => {
      if (typeof frame === "string") return frame;
      if (frame && typeof frame === "object" && "ref" in frame) {
        const ref = (frame as { ref?: unknown }).ref;
        return typeof ref === "string" ? ref : undefined;
      }
      return undefined;
    })
    .filter((ref): ref is string => Boolean(ref));
  const thumbnailDataUrl = refs.find(isImageRef);
  const frameRefs = refs.filter((frame) => !frame.startsWith("data:")).slice(0, 3);
  const stateText = observation.uncertain ? "待确认" : "AI 已确认";
  return {
    observationId: observation.id,
    eventId: observation.eventId,
    sceneId: observation.sceneId,
    severity: observation.severity,
    uncertain: Boolean(observation.uncertain),
    occurredAt: observation.createdAt,
    // 仅用本地固定模板，不引用模型 summary/labels 原文，避免身份或评价性措辞。
    text: `${severityLabel(observation.severity)}提醒 · ${stateText} · 证据 ${frameCount} 帧`,
    evidence: {
      observationId: observation.id,
      eventId: observation.eventId,
      frameCount,
      ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      frameRefs,
    },
  };
}

export function buildDailySummary(input: DailySummaryInput): DailySummary {
  const day = localDayKey(input.now);
  const eventsInDay = input.events.filter((event) => {
    const ts = eventTimestamp(event);
    return ts !== null && localDayKey(ts) === day;
  });
  const dayEventIds = new Set(eventsInDay.map((event) => String(event.id)));
  const observationsInDay = input.observations.filter(
    (obs) => localDayKey(obs.createdAt) === day,
  );
  const obsIdsInDay = new Set(observationsInDay.map((obs) => obs.id));
  const obsEventMap = new Map(input.observations.map((obs) => [obs.id, obs.eventId]));

  const falsePositiveObsIds = new Set<string>();
  for (const fb of input.feedback) {
    if (fb.type !== "false_positive") continue;
    if (obsIdsInDay.has(fb.observationId)) {
      falsePositiveObsIds.add(fb.observationId);
      continue;
    }
    const eventId = obsEventMap.get(fb.observationId);
    if (eventId && dayEventIds.has(eventId)) falsePositiveObsIds.add(fb.observationId);
  }

  let aiConfirmed = 0;
  let aiUncertain = 0;
  let falsePositive = 0;
  for (const obs of observationsInDay) {
    if (falsePositiveObsIds.has(obs.id)) {
      falsePositive += 1;
      continue;
    }
    if (obs.uncertain) aiUncertain += 1;
    else aiConfirmed += 1;
  }

  const devices = input.devices ?? [];
  let online = 0;
  let offline = 0;
  let attention = 0;
  const offlineNames: string[] = [];
  for (const device of devices) {
    if (device.state === "online") online += 1;
    else if (device.state === "offline") {
      offline += 1;
      if (device.name) offlineNames.push(device.name);
    } else attention += 1;
  }

  const candidates = observationsInDay
    .filter((obs) => !falsePositiveObsIds.has(obs.id))
    .slice()
    .sort((a, b) => {
      const bySeverity = severityRank(b.severity) - severityRank(a.severity);
      if (bySeverity !== 0) return bySeverity;
      if (a.uncertain !== b.uncertain) return a.uncertain ? 1 : -1;
      return b.createdAt - a.createdAt;
    })
    .slice(0, 3);

  const topItems = candidates.map(buildItem);
  const parts = [
    `今日事件 ${eventsInDay.length} 条`,
    `AI 确认 ${aiConfirmed} 条`,
    `待确认 ${aiUncertain} 条`,
    `误报 ${falsePositive} 条`,
    `设备在线 ${online}/${devices.length}`,
  ];
  if (offline > 0) parts.push(`离线 ${offline} 台`);
  if (attention > 0) parts.push(`需关注 ${attention} 台`);
  if (topItems.length > 0) parts.push(`最值得看 ${topItems.length} 条`);

  return {
    date: day,
    generatedAt: input.now,
    localOnly: true,
    eventCount: eventsInDay.length,
    aiConfirmed,
    aiUncertain,
    falsePositive,
    deviceHealth: { total: devices.length, online, offline, attention, offlineNames },
    topItems,
    text: `${parts.join("；")}。`,
  };
}