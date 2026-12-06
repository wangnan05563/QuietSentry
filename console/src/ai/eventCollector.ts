import type { AiEvent, SceneRule } from "./types";

export interface IngestResult {
  accepted: boolean;
  scene?: SceneRule;
  reason?: string;
}

export interface CollectorOptions {
  now?: () => number;
  /** 事件幂等窗口（同 event_id 只处理一次）。 */
  dedupeWindowMs?: number;
  /** 同场景相似帧去重窗口（PRD §10.5：60 秒）。 */
  similarFrameWindowMs?: number;
}

function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return Number.NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 时间计划：支持跨午夜窗口；空计划视为全天。 */
export function isWithinSchedule(scene: SceneRule, at: number): boolean {
  const windows = scene.trigger.schedule;
  if (!windows.length) return true;
  const date = new Date(at);
  const day = date.getDay() === 0 ? 7 : date.getDay();
  const minutes = date.getHours() * 60 + date.getMinutes();
  return windows.some((window) => {
    if (!window.days.includes(day)) return false;
    const start = toMinutes(window.start);
    const end = toMinutes(window.end);
    if (Number.isNaN(start) || Number.isNaN(end)) return false;
    return start <= end ? minutes >= start && minutes <= end : minutes >= start || minutes <= end;
  });
}

export function intersectsZones(left: number[] | undefined, right: number[]): boolean {
  if (!right.length) return true;
  if (!left || !left.length) return true;
  return left.some((zone) => right.includes(zone));
}

export function matchScene(event: AiEvent, scene: SceneRule, at = event.occurredAt): boolean {
  if (!scene.enabled) return false;
  if (scene.cameraId !== event.deviceId) return false;
  if (!scene.trigger.events.includes(event.type)) return false;
  if (!isWithinSchedule(scene, at)) return false;
  if (event.confidence < scene.gate.minConfidence) return false;
  if (!intersectsZones(event.zoneGrid, scene.gate.zoneGrid)) return false;
  return true;
}

/**
 * 事件收集与过滤：匹配启用场景，事件幂等，60 秒相似帧去重。
 * 冷却与免打扰属于告警层（alertPolicy），这里只做“是否值得分析”。
 */
export class EventCollector {
  private readonly seen = new Map<string, number>();
  private readonly recentFrames = new Map<string, number>();
  private readonly now: () => number;

  constructor(
    private readonly scenes: () => SceneRule[],
    private readonly options: CollectorOptions = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  ingest(event: AiEvent): IngestResult {
    const now = this.now();
    const dedupeWindow = this.options.dedupeWindowMs ?? 3600_000;
    const frameWindow = this.options.similarFrameWindowMs ?? 60_000;

    for (const [id, at] of this.seen) {
      if (now - at > dedupeWindow) this.seen.delete(id);
    }
    if (this.seen.has(event.eventId)) return { accepted: false, reason: "duplicate_event" };
    this.seen.set(event.eventId, now);

    if (event.frameHash) {
      const key = `${event.deviceId}:${event.frameHash}`;
      const last = this.recentFrames.get(key);
      if (last !== undefined && now - last < frameWindow) {
        return { accepted: false, reason: "similar_frame" };
      }
      this.recentFrames.set(key, now);
    }

    const scene = this.scenes().find((candidate) => matchScene(event, candidate, event.occurredAt));
    if (!scene) return { accepted: false, reason: "no_matching_scene" };
    return { accepted: true, scene };
  }

  reset(): void {
    this.seen.clear();
    this.recentFrames.clear();
  }
}
