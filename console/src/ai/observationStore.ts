import type { KeyValueStorage } from "./persistence";
import { loadStoredObservations, saveStoredObservations } from "./persistence";
import type { Observation } from "./types";

const DAY = 24 * 3600 * 1000;

/**
 * 观察存储：同 event 幂等；删除事件级联删除观察与证据引用；
 * 保留期不得超过源事件保留期（PRD §8.1 / §10.6）。
 * 传入 storage 时每次写入/清理都落盘（T09065），重启后 hydrate 恢复历史观察。
 */
export class ObservationStore {
  private readonly byId = new Map<string, Observation>();
  private readonly byEvent = new Map<string, string>();
  private hydrated = false;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly storage?: KeyValueStorage,
  ) {
    if (this.storage) this.hydrate(loadStoredObservations(this.storage));
  }

  /** 从持久化结果恢复；非法/缺失字段的条目已在 parse 阶段丢弃。 */
  hydrate(items: Observation[]): number {
    if (this.hydrated) return 0;
    this.hydrated = true;
    let loaded = 0;
    for (const item of items) {
      if (!item?.id || !item.eventId || this.byId.has(item.id)) continue;
      this.byId.set(item.id, { ...item });
      if (!this.byEvent.has(item.eventId)) this.byEvent.set(item.eventId, item.id);
      loaded += 1;
    }
    return loaded;
  }

  private persist(): void {
    if (!this.storage) return;
    saveStoredObservations([...this.byId.values()], this.storage);
  }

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
    this.persist();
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

  /** 删除事件对应的观察并返回被删的观察（用于级联清理反馈），同时落盘。 */
  removeByEvent(eventId: string): Observation | undefined {
    const id = this.byEvent.get(eventId);
    if (!id) return undefined;
    const existing = this.byId.get(id);
    this.byEvent.delete(eventId);
    this.byId.delete(id);
    this.persist();
    return existing;
  }

  deleteByEvent(eventId: string): number {
    return this.removeByEvent(eventId) ? 1 : 0;
  }

  /** 按保留期清理并返回被删观察列表（级联删除反馈用）。 */
  pruneReturning(retainDays: number): Observation[] {
    const cutoff = this.now() - retainDays * DAY;
    const removed: Observation[] = [];
    for (const [id, observation] of this.byId) {
      if (observation.createdAt < cutoff) {
        this.byId.delete(id);
        this.byEvent.delete(observation.eventId);
        removed.push(observation);
      }
    }
    if (removed.length) this.persist();
    return removed;
  }

  /** 按保留期清理；retainDays 不应超过场景配置与源事件保留期。 */
  prune(retainDays: number): number {
    return this.pruneReturning(retainDays).length;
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
    this.persist();
  }
}

export function makeObservationId(eventId: string, sceneVersion: number): string {
  return `obs-${eventId}-v${sceneVersion}`;
}
