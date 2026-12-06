import { describe, expect, it } from "vitest";
import { cropRectForZones, planFrames, scaleToLongEdge } from "./frameSelector";
import type { AiEvent, SceneRule } from "./types";

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在床内",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1, 4, 5], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否在床内", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: { alertWhen: ["baby_awake"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { baby_awake: "watch" } },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const event: AiEvent = {
  eventId: "e-1",
  deviceId: "dev-1",
  type: "motion",
  occurredAt: 0,
  confidence: 0.9,
  zoneGrid: [1],
};

describe("帧选择", () => {
  it("4 帧覆盖事件前中后，时间点固定", () => {
    const plan = planFrames(event, scene());
    expect(plan.frames).toHaveLength(4);
    expect(plan.frames.map((f) => f.purpose)).toEqual(["pre", "during", "during", "post"]);
    expect(plan.frames[0].atMs).toBe(-1500);
    expect(plan.frames[3].atMs).toBe(1000);
    expect(new Set(plan.frames.map((f) => f.hash)).size).toBe(4);
  });

  it("maxFrames 收敛到 1–4", () => {
    expect(planFrames(event, scene({ gate: { ...scene().gate, maxFrames: 9 } })).frames).toHaveLength(4);
    expect(planFrames(event, scene({ gate: { ...scene().gate, maxFrames: 0 } })).frames).toHaveLength(1);
    expect(planFrames(event, scene({ gate: { ...scene().gate, maxFrames: 2 } })).frames.map((f) => f.purpose)).toEqual([
      "pre",
      "during",
    ]);
  });

  it("预处理参数：长边 768、JPEG 80，云策略强制人脸模糊", () => {
    const plan = planFrames(event, scene());
    expect(plan.targetLongEdge).toBe(768);
    expect(plan.jpegQuality).toBe(80);
    expect(plan.faceBlur).toBe(false);
    const cloud = planFrames(event, scene({ privacy: { ...scene().privacy, modelPolicy: "local_preferred" } }));
    expect(cloud.faceBlur).toBe(true);
  });
});

describe("裁剪与缩放", () => {
  it("4×3 网格求最小包围盒", () => {
    expect(cropRectForZones([0, 1, 4, 5])).toEqual({ x: 0, y: 0, w: 0.5, h: 0.6667 });
    expect(cropRectForZones([6])).toEqual({ x: 0.5, y: 0.3333, w: 0.25, h: 0.3333 });
    expect(cropRectForZones(undefined)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(cropRectForZones([99])).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it("长边缩放到 768 且保持比例", () => {
    expect(scaleToLongEdge(1920, 1080)).toEqual({ width: 768, height: 432 });
    expect(scaleToLongEdge(640, 360)).toEqual({ width: 640, height: 360 });
    expect(scaleToLongEdge(0, 100)).toEqual({ width: 0, height: 0 });
  });
});

