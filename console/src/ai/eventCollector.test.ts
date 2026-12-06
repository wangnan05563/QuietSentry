import { describe, expect, it } from "vitest";
import { EventCollector, intersectsZones, isWithinSchedule, matchScene } from "./eventCollector";
import type { AiEvent, SceneRule } from "./types";

const MONDAY_10 = new Date(2026, 11, 7, 10, 0, 0).getTime();

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "scene-baby",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在床内",
    enabled: true,
    version: 1,
    trigger: { events: ["motion", "human"], schedule: [{ days: [1, 2, 3, 4, 5, 6, 7], start: "07:00", end: "21:00" }] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1, 4, 5], minConfidence: 0.45, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否在床内", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: { alertWhen: ["baby_awake"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { baby_awake: "watch" } },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: true, retainDays: 7, audio: false },
    createdAt: MONDAY_10,
    updatedAt: MONDAY_10,
    ...patch,
  };
}

function event(patch: Partial<AiEvent> = {}): AiEvent {
  return {
    eventId: "e-1",
    deviceId: "dev-1",
    type: "motion",
    occurredAt: MONDAY_10,
    confidence: 0.8,
    zoneGrid: [1],
    ...patch,
  };
}

describe("时间计划", () => {
  it("支持全天与跨午夜窗口", () => {
    expect(isWithinSchedule(scene(), MONDAY_10)).toBe(true);
    const night = scene({ trigger: { events: ["motion"], schedule: [{ days: [1], start: "22:00", end: "07:00" }] } });
    expect(isWithinSchedule(night, new Date(2026, 11, 7, 23, 0).getTime())).toBe(true);
    expect(isWithinSchedule(night, new Date(2026, 11, 7, 6, 30).getTime())).toBe(true);
    expect(isWithinSchedule(night, new Date(2026, 11, 7, 12, 0).getTime())).toBe(false);
    expect(isWithinSchedule(night, new Date(2026, 11, 8, 23, 0).getTime())).toBe(false);
  });
});

describe("场景匹配", () => {
  it("匹配设备、类型、时间、区域与置信度", () => {
    expect(matchScene(event(), scene())).toBe(true);
    expect(matchScene(event({ deviceId: "dev-2" }), scene())).toBe(false);
    expect(matchScene(event({ type: "sound" }), scene())).toBe(false);
    expect(matchScene(event({ confidence: 0.2 }), scene())).toBe(false);
    expect(matchScene(event({ zoneGrid: [9] }), scene())).toBe(false);
    expect(matchScene(event({ zoneGrid: undefined }), scene())).toBe(true);
  });

  it("区域求交：任一方为空视为不限制", () => {
    expect(intersectsZones([1], [0, 1])).toBe(true);
    expect(intersectsZones([2], [0, 1])).toBe(false);
    expect(intersectsZones(undefined, [0])).toBe(true);
    expect(intersectsZones([3], [])).toBe(true);
  });
});

describe("事件收集器", () => {
  it("接受命中场景的事件并返回场景", () => {
    const collector = new EventCollector(() => [scene()], { now: () => MONDAY_10 });
    const result = collector.ingest(event());
    expect(result.accepted).toBe(true);
    expect(result.scene?.sceneId).toBe("scene-baby");
  });

  it("同 event_id 幂等", () => {
    const collector = new EventCollector(() => [scene()], { now: () => MONDAY_10 });
    collector.ingest(event());
    expect(collector.ingest(event()).reason).toBe("duplicate_event");
  });

  it("60 秒内相似帧去重，超过窗口后放行", () => {
    let now = MONDAY_10;
    const collector = new EventCollector(() => [scene()], { now: () => now });
    expect(collector.ingest(event({ eventId: "e-1", frameHash: "h1" })).accepted).toBe(true);
    expect(collector.ingest(event({ eventId: "e-2", frameHash: "h1" })).reason).toBe("similar_frame");
    now += 61_000;
    expect(collector.ingest(event({ eventId: "e-3", frameHash: "h1" })).accepted).toBe(true);
  });

  it("无匹配场景时拒绝并说明原因", () => {
    const collector = new EventCollector(() => [scene({ enabled: false })], { now: () => MONDAY_10 });
    expect(collector.ingest(event()).reason).toBe("no_matching_scene");
  });
});
