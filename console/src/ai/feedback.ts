import type { KeyValueStorage } from "./persistence";
import { loadStoredFeedback, saveStoredFeedback } from "./persistence";
import type { AiFeedback, FeedbackType } from "./types";

export type FeedbackReason = "shadow" | "pet" | "screen" | "light" | "other";

export interface TuningSuggestion {
  reason: FeedbackReason;
  suggestion: string;
  /** 建议的灵敏度调整（负值降低），需用户确认后生效。 */
  sensitivityDelta?: number;
  /** 建议追加的反例描述。 */
  addNegativeExample?: string;
}

const SUGGESTIONS: Record<FeedbackReason, TuningSuggestion> = {
  shadow: {
    reason: "shadow",
    suggestion: "画面里是影子/窗帘晃动：建议降低灵敏度并缩小检测区域",
    sensitivityDelta: -0.1,
    addNegativeExample: "窗帘晃动投下的影子",
  },
  pet: {
    reason: "pet",
    suggestion: "宠物触发了场景：建议把宠物写入反例，并稍微降低灵敏度",
    sensitivityDelta: -0.05,
    addNegativeExample: "猫或狗经过画面",
  },
  screen: {
    reason: "screen",
    suggestion: "电视/屏幕画面被当成现场：建议调整时间段或排除屏幕所在区域",
    addNegativeExample: "电视屏幕里播放的人像",
  },
  light: {
    reason: "light",
    suggestion: "光线突变导致误报：建议提高置信度门槛或改用更稳定的时段",
    sensitivityDelta: -0.08,
  },
  other: { reason: "other", suggestion: "已记录，建议复核该场景的指令与反例描述" },
};

/** 误报原因 → 调参建议；只给建议，不自动改场景（需用户确认）。 */
export function suggestTuning(reason: FeedbackReason): TuningSuggestion {
  return SUGGESTIONS[reason];
}

export interface FeedbackStats {
  total: number;
  correct: number;
  falsePositive: number;
  missed: number;
  /** 误报率（false_positive / total），无反馈时为 0。 */
  falsePositiveRate: number;
  /** 准确率（correct / total），无反馈时为 0。 */
  accuracy: number;
}

/** 由已存储反馈计算统计，供 React 状态直接渲染。 */
export function feedbackStats(items: AiFeedback[], sceneId?: string): FeedbackStats {
  const list = sceneId ? items.filter((item) => item.sceneId === sceneId) : items;
  const correct = list.filter((item) => item.type === "correct").length;
  const falsePositive = list.filter((item) => item.type === "false_positive").length;
  const missed = list.filter((item) => item.type === "missed").length;
  return {
    total: list.length,
    correct,
    falsePositive,
    missed,
    falsePositiveRate: list.length ? falsePositive / list.length : 0,
    accuracy: list.length ? correct / list.length : 0,
  };
}

/** 反馈存储：按观察与场景聚合，供场景统计与调参建议使用；同 observationId 只保留最新一条（重复更新覆盖）。 */
export class FeedbackStore {
  private readonly items: AiFeedback[] = [];
  private nextId = 1;
  private readonly storage?: KeyValueStorage;

  constructor(
    private readonly now: () => number = Date.now,
    storage?: KeyValueStorage,
  ) {
    this.storage = storage;
    if (storage) this.hydrate(loadStoredFeedback(storage));
  }

  private hydrate(items: AiFeedback[]): void {
    for (const item of items) {
      if (!item?.id || !item.observationId) continue;
      if (this.items.some((existing) => existing.observationId === item.observationId)) continue;
      this.items.push({ ...item });
      const match = /^fb-(\d+)$/.exec(item.id);
      if (match) this.nextId = Math.max(this.nextId, Number(match[1]) + 1);
    }
  }

  private persist(): void {
    if (!this.storage) return;
    saveStoredFeedback(this.items, this.storage);
  }

  add(input: {
    observationId: string;
    sceneId: string;
    type: FeedbackType;
    reason?: FeedbackReason;
    note?: string;
  }): AiFeedback {
    const at = this.now();
    const existingIndex = this.items.findIndex((item) => item.observationId === input.observationId);
    if (existingIndex >= 0) {
      const existing = this.items[existingIndex];
      const updated: AiFeedback = {
        ...existing,
        sceneId: input.sceneId,
        type: input.type,
        reason: input.reason,
        note: input.note,
        updatedAt: at,
      };
      this.items[existingIndex] = updated;
      this.persist();
      return updated;
    }
    const feedback: AiFeedback = {
      id: `fb-${this.nextId++}`,
      observationId: input.observationId,
      sceneId: input.sceneId,
      type: input.type,
      reason: input.reason,
      note: input.note,
      createdAt: at,
    };
    this.items.push(feedback);
    this.persist();
    return feedback;
  }

  list(sceneId?: string): AiFeedback[] {
    if (!sceneId) return [...this.items];
    return this.items.filter((item) => item.sceneId === sceneId);
  }

  getByObservation(observationId: string): AiFeedback | undefined {
    return this.items.find((item) => item.observationId === observationId);
  }

  stats(sceneId?: string): FeedbackStats {
    const list = this.list(sceneId);
    const correct = list.filter((item) => item.type === "correct").length;
    const falsePositive = list.filter((item) => item.type === "false_positive").length;
    const missed = list.filter((item) => item.type === "missed").length;
    return {
      total: list.length,
      correct,
      falsePositive,
      missed,
      falsePositiveRate: list.length ? falsePositive / list.length : 0,
      accuracy: list.length ? correct / list.length : 0,
    };
  }

  /** 撤销某次观察的反馈；同一观察只保留最新一条，撤销时全部移除并落盘。 */
  remove(observationId: string): AiFeedback | undefined {
    const index = this.items.findIndex((item) => item.observationId === observationId);
    if (index < 0) return undefined;
    const removed = this.items.splice(index, 1)[0];
    for (let cursor = this.items.length - 1; cursor >= 0; cursor -= 1) {
      if (this.items[cursor].observationId === observationId) this.items.splice(cursor, 1);
    }
    this.persist();
    return removed;
  }

  /** 清理级联：事件/观察被删除或按保留期清理时同步移除对应反馈。 */
  removeByObservationIds(observationIds: string[]): number {
    if (!observationIds.length) return 0;
    const ids = new Set(observationIds);
    let removed = 0;
    for (let cursor = this.items.length - 1; cursor >= 0; cursor -= 1) {
      if (ids.has(this.items[cursor].observationId)) {
        this.items.splice(cursor, 1);
        removed += 1;
      }
    }
    if (removed) this.persist();
    return removed;
  }

  clear(): void {
    this.items.length = 0;
    this.nextId = 1;
    this.persist();
  }

  /** 某场景误报最多的原因，用于 UI 提示。 */
  topReason(sceneId: string): FeedbackReason | undefined {
    const counts = new Map<FeedbackReason, number>();
    for (const item of this.list(sceneId)) {
      if (item.type !== "false_positive" || !item.reason) continue;
      const reason = item.reason as FeedbackReason;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    let best: FeedbackReason | undefined;
    let bestCount = 0;
    for (const [reason, count] of counts) {
      if (count > bestCount) {
        best = reason;
        bestCount = count;
      }
    }
    return best;
  }
}
