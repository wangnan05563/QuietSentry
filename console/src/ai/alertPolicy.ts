import type { Observation, SceneRule, Severity } from "./types";

export interface AlertDecision {
  notify: boolean;
  severity: Severity;
  reason: string;
  message: string;
}

export interface QuietHours {
  /** HH:MM，本地时区，支持跨午夜。 */
  start: string;
  end: string;
}

const SEVERITY_ORDER: Severity[] = ["info", "watch", "urgent"];

function minutes(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

export function inQuietHours(window: QuietHours | undefined, at: number): boolean {
  if (!window) return false;
  const start = minutes(window.start);
  const end = minutes(window.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  const date = new Date(at);
  const now = date.getHours() * 60 + date.getMinutes();
  return start <= end ? now >= start && now <= end : now >= start || now <= end;
}

/**
 * 告警分级与降噪（PRD §10.2 第 10 步）：
 * uncertain 不推；info 不推；场景+标签冷却；同场景 60 秒合并；免打扰只压制 watch。
 */
export class AlertPolicy {
  private readonly labelCooldown = new Map<string, number>();
  private readonly sceneCooldown = new Map<string, { at: number; severity: Severity }>();

  constructor(
    private readonly options: { quietHours?: QuietHours; mergeWindowMs?: number; now?: () => number } = {},
  ) {}

  decide(observation: Observation, scene: SceneRule): AlertDecision {
    const now = this.options.now?.() ?? Date.now();
    const base = { severity: observation.severity, message: `${scene.name}：${observation.summary}` };

    if (observation.uncertain) return { ...base, notify: false, reason: "uncertain 不告警" };
    if (observation.severity === "info") return { ...base, notify: false, reason: "info 不推送" };
    if (inQuietHours(this.options.quietHours, now) && observation.severity !== "urgent") {
      return { ...base, notify: false, reason: "免打扰时段，watch 延后" };
    }

    const mergeWindow = this.options.mergeWindowMs ?? 60_000;
    for (const label of observation.labels) {
      const key = `${observation.sceneId}:${label}`;
      const last = this.labelCooldown.get(key);
      const cooldownMs = Math.max(scene.decision.cooldownSec, 0) * 1000;
      if (last !== undefined && now - last < cooldownMs) {
        return { ...base, notify: false, reason: `同标签冷却中（${scene.decision.cooldownSec}s）` };
      }
    }

    const lastScene = this.sceneCooldown.get(observation.sceneId);
    if (lastScene && now - lastScene.at < mergeWindow) {
      if (SEVERITY_ORDER.indexOf(observation.severity) <= SEVERITY_ORDER.indexOf(lastScene.severity)) {
        return { ...base, notify: false, reason: "同场景 60 秒内已提醒，合并" };
      }
    }

    for (const label of observation.labels) {
      this.labelCooldown.set(`${observation.sceneId}:${label}`, now);
    }
    this.sceneCooldown.set(observation.sceneId, { at: now, severity: observation.severity });
    return { ...base, notify: true, reason: "首次或已过冷却" };
  }

  /** 用户处理后可提前解除冷却（如“知道了”）。 */
  reset(sceneId?: string): void {
    if (!sceneId) {
      this.labelCooldown.clear();
      this.sceneCooldown.clear();
      return;
    }
    for (const key of [...this.labelCooldown.keys()]) {
      if (key.startsWith(`${sceneId}:`)) this.labelCooldown.delete(key);
    }
    this.sceneCooldown.delete(sceneId);
  }
}
