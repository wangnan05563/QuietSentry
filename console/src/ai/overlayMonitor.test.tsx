import { describe, expect, it } from "vitest";
import { validateObservation } from "./resultValidator";
import { buildSceneTemplate } from "./sceneTemplates";
import type { EvidenceFrame } from "./types";

const scene = buildSceneTemplate("door", { cameraId: "1", now: 1 });
const frames: EvidenceFrame[] = [{ index: 0, atMs: 0, purpose: "during", hash: "h0" }];
const base = {
  summary: "门口有人逗留",
  labels: ["person"],
  confidence: 0.9,
  evidence_indices: [0],
};

function validate(extra: Record<string, unknown>) {
  return validateObservation({
    raw: { ...base, ...extra },
    eventId: "e1",
    scene,
    modelId: "local-vlm",
    frames,
    latencyMs: 10,
    costCny: 0,
    now: 100,
  });
}

describe("T09068 模型框 Schema 校验", () => {
  it("接受归一化框并保留标签与置信度", () => {
    const result = validate({ boxes: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4, label: "person", confidence: 0.88 }] });
    expect(result.ok).toBe(true);
    expect(result.observation?.boxes).toEqual([
      { x: 0.1, y: 0.2, w: 0.3, h: 0.4, label: "person", confidence: 0.88 },
    ]);
  });

  it("未给框时 boxes 为空；缺 label 时回落到场景首个标签", () => {
    expect(validate({}).observation?.boxes).toBeUndefined();
    expect(validate({ boxes: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] }).observation?.boxes?.[0].label).toBeTruthy();
  });

  it("拒绝越界、负宽高、非数字、超量框与非法置信度", () => {
    expect(validate({ boxes: [{ x: 0.8, y: 0, w: 0.5, h: 0.2 }] }).reason).toContain("框坐标越界");
    expect(validate({ boxes: [{ x: 0.1, y: 0.1, w: 0, h: 0.2 }] }).reason).toContain("框坐标越界");
    expect(validate({ boxes: [{ x: "a", y: 0, w: 0.2, h: 0.2 }] }).reason).toContain("数字");
    expect(validate({ boxes: Array.from({ length: 9 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })) }).reason).toContain("超过 8");
    expect(validate({ boxes: [{ x: 0, y: 0, w: 0.2, h: 0.2, confidence: 1.5 }] }).reason).toContain("置信度");
    expect(validate({ boxes: "bad" }).reason).toContain("数组");
  });
});