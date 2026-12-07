import { describe, expect, it } from "vitest";
import {
  AI_SCENES_STORAGE_KEY,
  loadScenes,
  parseScenes,
  persistScenes,
  upsertScene,
  type SceneStorage,
} from "./sceneStore";
import type { SceneRule } from "./types";

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "scene-baby",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在婴儿床内醒来",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["婴儿床"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否在婴儿床内醒来", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: { alertWhen: ["baby_awake"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { baby_awake: "watch" } },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

function memoryStorage(seed: Record<string, string> = {}): SceneStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("场景持久化与版本", () => {
  it("坏数据回落为空列表", () => {
    expect(parseScenes(null)).toEqual([]);
    expect(parseScenes("{")).toEqual([]);
    expect(parseScenes('{"sceneId":"x"}')).toEqual([]);
  });

  it("持久化后可重新加载", () => {
    const storage = memoryStorage();
    persistScenes([scene()], storage);
    expect(storage.data[AI_SCENES_STORAGE_KEY]).toContain("scene-baby");
    expect(loadScenes(storage)).toHaveLength(1);
    expect(loadScenes(storage)[0].name).toBe("宝宝看护");
  });

  it("新场景为 v1，再次保存升到 v2 且保留创建时间", () => {
    const first = upsertScene([], scene({ version: 3, createdAt: NOW - 1000 }));
    expect(first[0].version).toBe(3);
    const second = upsertScene(first, scene({ instruction: "改成宝宝坐起时提醒" }));
    expect(second).toHaveLength(1);
    expect(second[0].version).toBe(4);
    expect(second[0].createdAt).toBe(NOW - 1000);
    expect(second[0].instruction).toContain("坐起");
  });

  it("对话创建按名称归并同一场景", () => {
    const list = [scene()];
    const merged = upsertScene(list, scene({ sceneId: "new-id", name: "宝宝看护" }), { matchByName: true });
    expect(merged).toHaveLength(1);
    expect(merged[0].sceneId).toBe("scene-baby");
    expect(merged[0].version).toBe(2);
  });
});
