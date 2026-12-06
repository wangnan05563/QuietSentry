import type { Observation } from "./types";

const DAY = 24 * 3600 * 1000;

/**
 * 观察存储：同 event 幂等；删除事件级联删除观察与证据引用；
 * 保留期不得超过源事件保留期（PRD §8.1 / §10.6）。
 */
export class ObservationStore {
  private readonly byId = new Map<string, Observation>();
  private readonly byEvent = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  add(observation: Observation): Observation {
    const existingId = this.byEvent.get(observation.eventId);
    if (existingId) {
      const existing = this.byId.get(existingId);
      if (existing) return existing;
    }
    const stored: Observation = {
      ...observation,
      state: observation.state === "decided" ? "stored" : observation.state,
    };
    this.byId.set(stored.id, stored);
    this.byEvent.set(stored.eventId, stored.id);
    return stored;
  }

  get(id: string): Observation | undefined {
    return this.byId.get(id);
  }

  getByEvent(eventId: string): Observation | undefined {
    const id = this.byEvent.get(eventId);
    return id ? this.byId.get(id) : undefined;
  }

  listByScene(sceneId: string, limit = 50): Observation[] {
    return [...this.byId.values()]
      .filter((item) => item.sceneId === sceneId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  listRecent(limit = 20): Observation[] {
    return [...this.byId.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  deleteByEvent(eventId: string): number {
    const id = this.byEvent.get(eventId);
    if (!id) return 0;
    this.byEvent.delete(eventId);
    return this.byId.delete(id) ? 1 : 0;
  }

  /** 按保留期清理；retainDays 不应超过场景配置与源事件保留期。 */
  prune(retainDays: number): number {
    const cutoff = this.now() - retainDays * DAY;
    let removed = 0;
    for (const [id, observation] of this.byId) {
      if (observation.createdAt < cutoff) {
        this.byId.delete(id);
        this.byEvent.delete(observation.eventId);
        removed += 1;
      }
    }
    return removed;
  }

  stats(): { total: number; uncertain: number; bySeverity: Record<string, number> } {
    const bySeverity: Record<string, number> = { info: 0, watch: 0, urgent: 0 };
    let uncertain = 0;
    for (const observation of this.byId.values()) {
      bySeverity[observation.severity] = (bySeverity[observation.severity] ?? 0) + 1;
      if (observation.uncertain) uncertain += 1;
    }
    return { total: this.byId.size, uncertain, bySeverity };
  }

  clear(): void {
    this.byId.clear();
    this.byEvent.clear();
  }
}

export function makeObservationId(eventId: string, sceneVersion: number): string {
  return `obs-${eventId}-v${sceneVersion}`;
}
