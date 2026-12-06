import { describe, expect, it } from "vitest";
import { dryRunScene } from "./dryRun";
import type { AiEvent, SceneRule } from "./types";

const now = new Date(2026, 11, 7, 12, 0, 0).getTime();

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否醒来",
    enabled: true,
    version: 1,
    trigger: { events: ["motion", "human"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否醒来", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: { alertWhen: ["baby_awake"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { baby_awake: "watch" } },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

function event(minutesAgo: number, patch: Partial<AiEvent> = {}): AiEvent {
  return {
    eventId: `e-${minutesAgo}`,
    deviceId: "dev-1",
    type: "motion",
    occurredAt: now - minutesAgo * 60_000,
    confidence: 0.9,
    zoneGrid: [1],
    label: "baby_awake",
    ...patch,
  };
}

describe("场景试运行", () => {
  it("回放 24 小时并估算告警次数", () => {
    const result = dryRunScene({
      scene: scene(),
      events: [event(10), event(11), event(60), event(60 * 30)],
      now,
    });
    expect(result.totalEvents).toBe(3);
    expect(result.matched).toBe(3);
    expect(result.estimatedAlerts).toBe(2);
    expect(result.labels.baby_awake).toBe(2);
  });

  it("无事件与无命中给出可操作提示", () => {
    expect(dryRunScene({ scene: scene(), events: [], now }).notes[0]).toContain("没有事件");
    const other = dryRunScene({ scene: scene(), events: [event(10, { deviceId: "dev-2" })], now });
    expect(other.matched).toBe(0);
    expect(other.notes[0]).toContain("没有命中");
  });

  it("影子/屏幕命中提示补充反例", () => {
    const result = dryRunScene({ scene: scene(), events: [event(5, { label: "电视屏幕" })], now });
    expect(result.notes.join()).toContain("反例");
  });
});

