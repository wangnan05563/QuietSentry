import { describe, expect, it } from "vitest";
import { FeedbackStore, suggestTuning } from "./feedback";

describe("误报反馈", () => {
  it("按原因给出调参建议，需确认后才生效", () => {
    expect(suggestTuning("shadow").sensitivityDelta).toBeLessThan(0);
    expect(suggestTuning("shadow").addNegativeExample).toContain("影子");
    expect(suggestTuning("pet").suggestion).toContain("宠物");
    expect(suggestTuning("screen").suggestion).toContain("时间段");
    expect(suggestTuning("other").suggestion).toContain("复核");
  });

  it("统计误报率与漏报数，可按场景过滤", () => {
    let now = 1;
    const store = new FeedbackStore(() => now++);
    store.add({ observationId: "o1", sceneId: "s1", type: "correct" });
    store.add({ observationId: "o2", sceneId: "s1", type: "false_positive", reason: "shadow" });
    store.add({ observationId: "o3", sceneId: "s1", type: "false_positive", reason: "shadow" });
    store.add({ observationId: "o4", sceneId: "s1", type: "missed" });
    store.add({ observationId: "o5", sceneId: "s2", type: "false_positive", reason: "pet" });

    const stats = store.stats("s1");
    expect(stats.total).toBe(4);
    expect(stats.falsePositive).toBe(2);
    expect(stats.missed).toBe(1);
    expect(stats.falsePositiveRate).toBeCloseTo(0.5);
    expect(store.stats().total).toBe(5);
    expect(store.topReason("s1")).toBe("shadow");
    expect(store.topReason("s2")).toBe("pet");
  });
});
