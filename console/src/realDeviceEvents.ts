import type { Device, EventType, SecurityEvent } from "./types";

/** 设备端 /api/events 的原始条目（DeviceServer.eventJson）。 */
export interface RawRealEvent {
  id: number;
  type: string;
  occurredAt: number;
  confidence: number;
  triggers?: number;
  status?: string;
  read?: boolean;
  locked?: boolean;
  synced?: boolean;
  clipOffsetMs?: number;
  hasThumbnail?: boolean;
  hasClip?: boolean;
  hasPrev?: boolean;
}

export interface RealEventsPage {
  events?: RawRealEvent[];
  nextCursor?: number;
}

const eventTypeLabel: Record<EventType, string> = {
  person: "人形",
  motion: "移动",
  sound: "异常声音",
};

const KNOWN_TYPES: EventType[] = ["person", "motion", "sound"];
export const PRE_ROLL_MS = 5_000;

/** 与 Android EventPlayerActivity 同一口径：只有真的有 prev 才借前片尾部。 */
export function deviceClipPlan(
  offsetMs: number | undefined,
  hasPrev: boolean | undefined,
): { prevSeconds: number; mainStartSeconds: number } {
  const offset = Math.max(0, offsetMs ?? 0);
  const preludeMs = hasPrev && offset < PRE_ROLL_MS ? PRE_ROLL_MS - offset : 0;
  return {
    prevSeconds: Math.round(preludeMs / 100) / 10,
    mainStartSeconds: Math.round(Math.max(0, offset - PRE_ROLL_MS) / 100) / 10,
  };
}

/** 真机事件在 UI 里的临时 id：负数避免与演示事件（101/102/103）撞号。 */
let nextRealEventId = -1;

export function resetRealEventIdsForTest() {
  nextRealEventId = -1;
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

/** 与演示事件同一展示口径（今天/昨天/月-日），跨天不靠字符串猜。 */
export function formatEventTime(ms: number, now: Date = new Date()): string {
  const at = new Date(ms);
  const hms = `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  if (at.toDateString() === now.toDateString()) return `今天 ${hms}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `昨天 ${hms}`;
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${hms}`;
}

export function mapRealEvent(
  raw: RawRealEvent,
  device: Device,
  now: Date = new Date(),
  id: number = nextRealEventId--,
): SecurityEvent {
  const type: EventType = KNOWN_TYPES.includes(raw.type as EventType)
    ? (raw.type as EventType)
    : "motion";
  const clipPlan = deviceClipPlan(raw.clipOffsetMs, raw.hasPrev);
  return {
    id,
    type,
    title: `${device.name}检测到${eventTypeLabel[type]}`,
    deviceId: device.id,
    occurredAt: formatEventTime(raw.occurredAt, now),
    occurredAtMs: raw.occurredAt,
    confidence: Math.max(0, Math.min(100, Math.round(raw.confidence ?? 0))),
    locked: Boolean(raw.locked),
    read: Boolean(raw.read),
    clipAvailable: Boolean(raw.hasClip || raw.hasPrev),
    prevSeconds: clipPlan.prevSeconds,
    mainStartSeconds: clipPlan.mainStartSeconds,
    clipOffsetMs: Math.max(0, raw.clipOffsetMs ?? 0),
    hasPrev: Boolean(raw.hasPrev),
    source: "real",
    remoteId: raw.id,
  };
}

/**
 * 增量对账：同一设备的旧真机事件按 remoteId 复用（保留 UI id 与已读态），
 * 演示设备的事件、其他真机的事件原样保留，避免两套数据互相覆盖。
 */
export function mergeRealDeviceEvents(
  current: SecurityEvent[],
  deviceId: number,
  incoming: SecurityEvent[],
): SecurityEvent[] {
  const existing = new Map(
    current
      .filter((event) => event.source === "real" && event.deviceId === deviceId)
      .map((event) => [event.remoteId, event]),
  );
  const incomingByRemote = new Map(incoming.map((event) => [event.remoteId, event]));
  const updated: SecurityEvent[] = current
    .filter((event) => event.source === "real" && event.deviceId === deviceId)
    .map((event) => {
      const next = incomingByRemote.get(event.remoteId);
      if (!next) return event;
      incomingByRemote.delete(event.remoteId);
      return { ...next, id: event.id, read: event.read || next.read };
    });
  for (const event of incomingByRemote.values()) {
    if (!existing.has(event.remoteId)) updated.push(event);
  }
  const kept = current.filter(
    (event) => !(event.source === "real" && event.deviceId === deviceId),
  );
  return sortSecurityEvents([...kept, ...updated]);
}

/** 真机事件按毫秒时间倒序；演示事件没有真实时刻，排在真机事件之后并保持原顺序。 */
export function sortSecurityEvents(events: SecurityEvent[]): SecurityEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((left, right) => {
      const leftAt = left.event.occurredAtMs;
      const rightAt = right.event.occurredAtMs;
      if (leftAt === undefined && rightAt === undefined) return left.index - right.index;
      if (leftAt === undefined) return 1;
      if (rightAt === undefined) return -1;
      return rightAt - leftAt || left.index - right.index;
    })
    .map((item) => item.event);
}

/**
 * 游标推进：设备端按 `occurredAt > since` 过滤，游标必须取本页最大 occurredAt，
 * 而不是 nextCursor（nextCursor 只在整页取满时给出，用它会在“页未满”时重复拉取）。
 */
export function nextEventCursor(previous: number, page: RealEventsPage): number {
  return (page.events ?? []).reduce(
    (cursor, event) => Math.max(cursor, event.occurredAt || 0),
    previous,
  );
}

/**
 * 事件刚入库时还没有可播片段，分片要等 30 秒上限收尾后才回填 hasClip。
 * 每轮只拉 `occurredAt > cursor` 会让这些事件永远停在“检测中”，
 * 因此轮询时回看最近 2 分钟，靠 remoteId 合并刷新 clipAvailable。
 */
export const REAL_EVENT_REFRESH_LOOKBACK_MS = 120_000;

export function eventRefreshSince(previous: number, lookbackMs = REAL_EVENT_REFRESH_LOOKBACK_MS): number {
  return Math.max(0, previous - lookbackMs);
}
