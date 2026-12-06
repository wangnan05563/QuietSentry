import { describe, expect, it } from "vitest";
import { ObservationStore } from "./observationStore";
import type { Observation } from "./types";

function observation(patch: Partial<Observation> = {}): Observation {
  return {
    id: "obs-1",
    eventId: "e1",
    sceneId: "s1",
    sceneVersion: 1,
    modelId: "local-vlm",
    summary: "宝宝在床内",
    labels: ["baby_awake"],
    confidence: 0.9,
    severity: "watch",
    state: "decided",
    uncertain: false,
    evidenceFrames: [{ index: 0, atMs: 0, purpose: "during", hash: "h" }],
    latencyMs: 800,
    costCny: 0,
    createdAt: 1000,
    ...patch,
  };
}

describe("观察存储", () => {
  it("写入后状态为 stored，可按 id/事件/场景检索", () => {
    const store = new ObservationStore();
    const stored = store.add(observation());
    expect(stored.state).toBe("stored");
    expect(store.get("obs-1")?.eventId).toBe("e1");
    expect(store.getByEvent("e1")?.id).toBe("obs-1");
    expect(store.listByScene("s1")).toHaveLength(1);
  });

  it("同 event 幂等，不产生第二条", () => {
    const store = new ObservationStore();
    store.add(observation());
    store.add(observation({ id: "obs-2" }));
    expect(store.stats().total).toBe(1);
    expect(store.getByEvent("e1")?.id).toBe("obs-1");
  });

  it("删除事件级联删除观察", () => {
    const store = new ObservationStore();
    store.add(observation());
    expect(store.deleteByEvent("e1")).toBe(1);
    expect(store.getByEvent("e1")).toBeUndefined();
    expect(store.deleteByEvent("missing")).toBe(0);
  });

  it("按保留期裁剪并统计", () => {
    const day = 24 * 3600 * 1000;
    const store = new ObservationStore(() => 10 * day);
    store.add(observation({ id: "obs-1", eventId: "e1", createdAt: 1 * day }));
    store.add(observation({ id: "obs-2", eventId: "e2", createdAt: 9 * day, severity: "urgent" }));
    expect(store.stats()).toEqual({ total: 2, uncertain: 0, bySeverity: { info: 0, watch: 1, urgent: 1 } });
    expect(store.prune(5)).toBe(1);
    expect(store.stats().total).toBe(1);
  });

  it("近期列表按时间倒序", () => {
    const store = new ObservationStore();
    store.add(observation({ id: "a", eventId: "e1", createdAt: 1 }));
    store.add(observation({ id: "b", eventId: "e2", createdAt: 2 }));
    expect(store.listRecent().map((item) => item.id)).toEqual(["b", "a"]);
  });
});
