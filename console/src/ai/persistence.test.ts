import { describe, expect, it } from "vitest";
import { AiRuntime } from "./aiRuntime";
import { FeedbackStore, feedbackStats } from "./feedback";
import { ObservationStore } from "./observationStore";
import {
  AI_OBSERVATIONS_STORAGE_KEY,
  MemoryKeyValueStorage,
  loadStoredFeedback,
  loadStoredObservations,
} from "./persistence";
import { buildSceneTemplate } from "./sceneTemplates";
import { AiStateMachine } from "./stateMachine";
import type { AiModel, Observation } from "./types";

const NOW = new Date(2026, 11, 18, 10, 0, 0).getTime();

function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    id: "obs-1-v1",
    eventId: "1",
    sceneId: "door",
    sceneVersion: 1,
    modelId: "local-vlm",
    summary: "门口有一人停留",
    labels: ["person"],
    confidence: 0.88,
    severity: "watch",
    state: "stored",
    uncertain: false,
    evidenceFrames: [{ index: 0, atMs: 0, purpose: "during", hash: "h0" }],
    latencyMs: 120,
    costCny: 0,
    createdAt: NOW,
    ...overrides,
  };
}

describe("T09065 AI 观察与反馈本地持久化", () => {
  it("观察写入后落盘，重启（新实例）可恢复历史观察", () => {
    const storage = new MemoryKeyValueStorage();
    const first = new ObservationStore(() => NOW, storage);
    first.add(observation());
    expect(storage.getItem(AI_OBSERVATIONS_STORAGE_KEY)).toContain("obs-1-v1");

    const restarted = new ObservationStore(() => NOW, storage);
    expect(restarted.get("obs-1-v1")?.summary).toBe("门口有一人停留");
    expect(restarted.getByEvent("1")?.id).toBe("obs-1-v1");
    expect(restarted.stats().total).toBe(1);
  });

  it("损坏或非法条目被忽略，不让持久化数据拖垮启动", () => {
    const storage = new MemoryKeyValueStorage();
    storage.setItem(AI_OBSERVATIONS_STORAGE_KEY, '{bad json');
    expect(loadStoredObservations(storage)).toEqual([]);
    storage.setItem(
      AI_OBSERVATIONS_STORAGE_KEY,
      JSON.stringify([observation(), { id: "broken" }, null]),
    );
    const restored = new ObservationStore(() => NOW, storage);
    expect(restored.listRecent().map((item) => item.id)).toEqual(["obs-1-v1"]);
  });

  it("反馈同 observationId 覆盖更新（不重复计数），撤销落盘且重启不复活", () => {
    const storage = new MemoryKeyValueStorage();
    const store = new FeedbackStore(() => NOW, storage);
    const first = store.add({ observationId: "obs-1-v1", sceneId: "door", type: "false_positive", reason: "pet" });
    const updated = store.add({ observationId: "obs-1-v1", sceneId: "door", type: "correct" });
    expect(updated.id).toBe(first.id);
    expect(store.list()).toHaveLength(1);
    expect(store.stats("door").accuracy).toBe(1);
    expect(feedbackStats(store.list(), "door").falsePositive).toBe(0);

    const restarted = new FeedbackStore(() => NOW, storage);
    expect(restarted.getByObservation("obs-1-v1")?.type).toBe("correct");
    expect(restarted.list()).toHaveLength(1);

    restarted.remove("obs-1-v1");
    expect(loadStoredFeedback(storage)).toEqual([]);
    expect(new FeedbackStore(() => NOW, storage).list()).toEqual([]);
  });

  it("事件删除与保留期清理级联删除观察和反馈，并同步持久化", () => {
    const storage = new MemoryKeyValueStorage();
    const machine = new AiStateMachine();
    const model: AiModel = {
      id: "local-vlm",
      kind: "vlm",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl:3b",
      privacy: "local",
      capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
      enabled: true,
    };
    const runtime = new AiRuntime({
      machine,
      models: () => [model],
      scenes: () => [buildSceneTemplate("door", { cameraId: "1", now: NOW })],
      autoTick: false,
      storage,
      now: () => NOW + 2 * 24 * 3600 * 1000,
    });
    runtime.store.add(observation({ id: "obs-1-v1", eventId: "1" }));
    runtime.store.add(observation({ id: "obs-2-v1", eventId: "2", createdAt: NOW }));
    runtime.recordFeedback({ observationId: "obs-1-v1", sceneId: "door", type: "correct" });
    runtime.recordFeedback({ observationId: "obs-2-v1", sceneId: "door", type: "false_positive", reason: "shadow" });

    expect(runtime.removeEventData("1")).toEqual({ observations: 1, feedback: 1 });
    expect(runtime.feedbackItems().map((item) => item.observationId)).toEqual(["obs-2-v1"]);

    // 保留期 1 天：createdAt=NOW 的 obs-2 已过期，观察与反馈一起清理。
    expect(runtime.pruneData(1)).toEqual({ observations: 1, feedback: 1 });
    expect(runtime.observations()).toEqual([]);
    expect(runtime.feedbackItems()).toEqual([]);
    expect(loadStoredObservations(storage)).toEqual([]);
    expect(loadStoredFeedback(storage)).toEqual([]);
    runtime.dispose();
  });
});