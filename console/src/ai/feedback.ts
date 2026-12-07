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

/** 反馈存储：按观察与场景聚合，供场景统计与调参建议使用。 */
export class FeedbackStore {
  private readonly items: AiFeedback[] = [];
  private nextId = 1;

  constructor(private readonly now: () => number = Date.now) {}

  add(input: {
    observationId: string;
    sceneId: string;
    type: FeedbackType;
    reason?: FeedbackReason;
    note?: string;
  }): AiFeedback {
    const feedback: AiFeedback = {
      id: `fb-${this.nextId++}`,
      observationId: input.observationId,
      sceneId: input.sceneId,
      type: input.type,
      reason: input.reason,
      note: input.note,
      createdAt: this.now(),
    };
    this.items.push(feedback);
    return feedback;
  }

  list(sceneId?: string): AiFeedback[] {
    if (!sceneId) return [...this.items];
    return this.items.filter((item) => item.sceneId === sceneId);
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

  /** 撤销某次观察的反馈；同一观察只保留最新一条。 */
  remove(observationId: string): AiFeedback | undefined {
    const index = this.items.findIndex((item) => item.observationId === observationId);
    if (index < 0) return undefined;
    return this.items.splice(index, 1)[0];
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
