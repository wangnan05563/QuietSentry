import { describe, expect, it } from "vitest";
import { validateObservation } from "./resultValidator";
import type { EvidenceFrame, SceneRule } from "./types";

const frames: EvidenceFrame[] = [
  { index: 0, atMs: -1500, purpose: "pre", hash: "a" },
  { index: 1, atMs: 0, purpose: "during", hash: "b" },
  { index: 2, atMs: 1000, purpose: "post", hash: "c" },
];

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在床内",
    enabled: true,
    version: 2,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 3 },
    verify: { instruction: "判断宝宝是否在床内", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: ["baby_awake", "baby_missing"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch", baby_missing: "urgent" },
    },
    actions: [],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

function input(raw: unknown, patch: Partial<SceneRule> = {}) {
  return {
    raw,
    eventId: "e1",
    scene: scene(patch),
    modelId: "local-vlm",
    frames,
    latencyMs: 1200,
    costCny: 0,
    now: 1000,
  };
}

const valid = { summary: "宝宝在床内清醒", labels: ["baby_awake"], confidence: 0.9, evidence_indices: [0, 1] };

describe("结果校验", () => {
  it("合法输出生成 decided 观察", () => {
    const result = validateObservation(input(valid));
    expect(result.ok).toBe(true);
    expect(result.observation?.id).toBe("obs-e1-v2");
    expect(result.observation?.severity).toBe("watch");
    expect(result.observation?.uncertain).toBe(false);
    expect(result.observation?.state).toBe("decided");
    expect(result.observation?.evidenceFrames).toHaveLength(3);
  });

  it("severity 取标签映射的最高级", () => {
    const result = validateObservation(input({ ...valid, labels: ["baby_awake", "baby_missing"] }));
    expect(result.observation?.severity).toBe("urgent");
  });

  it("低置信度 → uncertain 且降为 info", () => {
    const result = validateObservation(input({ ...valid, confidence: 0.4 }));
    expect(result.observation?.uncertain).toBe(true);
    expect(result.observation?.severity).toBe("info");
  });

  it("非目标标签不告警", () => {
    const result = validateObservation(input({ ...valid, labels: ["empty_crib"] }));
    expect(result.observation?.severity).toBe("info");
  });

  it("低置信度无标签 → uncertain，不因 labels 为空丢弃观察", () => {
    const result = validateObservation(input({ ...valid, labels: [], confidence: 0.15 }));
    expect(result.ok).toBe(true);
    expect(result.observation?.uncertain).toBe(true);
    expect(result.observation?.severity).toBe("info");
    expect(result.observation?.labels).toEqual([]);
    expect(result.flags).toEqual(["empty_labels"]);
  });

  it("高置信度但无标签 → uncertain，不因模型自相矛盾丢弃观察", () => {
    const result = validateObservation(input({ ...valid, labels: [], confidence: 0.92 }));
    expect(result.ok).toBe(true);
    expect(result.observation?.uncertain).toBe(true);
    expect(result.observation?.severity).toBe("info");
    expect(result.observation?.labels).toEqual([]);
    expect(result.flags).toEqual(["empty_labels"]);
  });

  it("词表外的标签标记 unknown_labels；全都不认识时按无标签处理", () => {
    const partial = validateObservation(input({ ...valid, labels: ["baby_awake", "有人在门口"], confidence: 0.92 }));
    expect(partial.ok).toBe(true);
    expect(partial.flags).toEqual(["unknown_labels"]);
    expect(partial.observation?.uncertain).toBe(false);

    const allUnknown = validateObservation(input({ ...valid, labels: ["有人在门口"], confidence: 0.92 }));
    expect(allUnknown.observation?.uncertain).toBe(true);
    expect(allUnknown.observation?.severity).toBe("info");
    expect(allUnknown.flags).toEqual(["unknown_labels"]);
  });

  it("字段边界：summary 超长、labels 超量、confidence 越界", () => {
    expect(validateObservation(input({ ...valid, summary: "很".repeat(201) })).ok).toBe(false);
    expect(validateObservation(input({ ...valid, labels: ["a", "b", "c", "d", "e", "f", "g"] })).ok).toBe(false);
    expect(validateObservation(input({ ...valid, confidence: 1.2 })).ok).toBe(false);
    expect(validateObservation(input(null)).ok).toBe(false);
  });

  it("证据帧序号必须在提供的帧范围内", () => {
    expect(validateObservation(input({ ...valid, evidence_indices: [9] })).ok).toBe(false);
    expect(validateObservation(input({ ...valid, evidence_indices: [] })).ok).toBe(false);
    expect(validateObservation(input({ ...valid, evidence_indices: [0] })).ok).toBe(true);
  });

  it("拒绝身份、医疗与法律断言", () => {
    expect(validateObservation(input({ ...valid, summary: "这个人名叫张三" })).reason).toContain("身份");
    expect(validateObservation(input({ ...valid, summary: "宝宝发烧了，建议吃药" })).reason).toContain("医疗");
    expect(validateObservation(input({ ...valid, labels: ["legal_liability"] , summary: "可能违法" })).reason).toContain(
      "法律",
    );
  });
});
