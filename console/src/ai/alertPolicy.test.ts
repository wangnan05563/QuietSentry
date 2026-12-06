import { describe, expect, it } from "vitest";
import { AlertPolicy, inQuietHours } from "./alertPolicy";
import type { Observation, SceneRule } from "./types";

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在床内",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否在床内", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: ["baby_awake"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch" },
    },
    actions: [],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

function observation(patch: Partial<Observation> = {}): Observation {
  return {
    id: "o1",
    eventId: "e1",
    sceneId: "s1",
    sceneVersion: 1,
    modelId: "local",
    summary: "宝宝坐起来了",
    labels: ["baby_awake"],
    confidence: 0.9,
    severity: "watch",
    state: "stored",
    uncertain: false,
    evidenceFrames: [],
    latencyMs: 100,
    costCny: 0,
    createdAt: 0,
    ...patch,
  };
}

describe("免打扰", () => {
  it("支持跨午夜窗口", () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 6, h, m).getTime();
    expect(inQuietHours({ start: "22:00", end: "07:00" }, at(23))).toBe(true);
    expect(inQuietHours({ start: "22:00", end: "07:00" }, at(6, 30))).toBe(true);
    expect(inQuietHours({ start: "22:00", end: "07:00" }, at(12))).toBe(false);
    expect(inQuietHours(undefined, at(23))).toBe(false);
  });
});

describe("告警决策", () => {
  it("uncertain 与 info 不推送", () => {
    const policy = new AlertPolicy();
    expect(policy.decide(observation({ uncertain: true }), scene()).notify).toBe(false);
    expect(policy.decide(observation({ severity: "info" }), scene()).notify).toBe(false);
  });

  it("首次 watch 推送，冷却内同标签合并", () => {
    let now = 1000;
    const policy = new AlertPolicy({ now: () => now });
    const first = policy.decide(observation(), scene());
    expect(first.notify).toBe(true);
    expect(first.message).toContain("宝宝看护");
    now += 1000;
    expect(policy.decide(observation(), scene()).notify).toBe(false);
    now += 300_000;
    expect(policy.decide(observation(), scene()).notify).toBe(true);
  });

  it("同场景 60 秒内低级别不重复，urgent 可升级", () => {
    let now = 10_000;
    const policy = new AlertPolicy({ now: () => now });
    expect(policy.decide(observation({ labels: ["baby_awake"] }), scene()).notify).toBe(true);
    now += 5_000;
    const urgent = observation({ severity: "urgent", labels: ["baby_missing"], summary: "宝宝不在床内" });
    expect(policy.decide(urgent, scene()).notify).toBe(true);
  });

  it("免打扰只压制 watch，urgent 仍提醒", () => {
    const at = new Date(2026, 11, 6, 23, 0).getTime();
    const policy = new AlertPolicy({ now: () => at, quietHours: { start: "22:00", end: "07:00" } });
    expect(policy.decide(observation(), scene()).notify).toBe(false);
    expect(policy.decide(observation({ severity: "urgent", labels: ["baby_missing"] }), scene()).notify).toBe(true);
  });

  it("reset 后可立即再次提醒", () => {
    const policy = new AlertPolicy({ now: () => 1000 });
    policy.decide(observation(), scene());
    expect(policy.decide(observation(), scene()).notify).toBe(false);
    policy.reset();
    expect(policy.decide(observation(), scene()).notify).toBe(true);
  });
});
