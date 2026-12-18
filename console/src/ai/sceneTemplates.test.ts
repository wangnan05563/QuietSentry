import { describe, expect, it } from "vitest";
import {
  DEFAULT_CAPABILITY_BOUNDARY,
  SCENE_TEMPLATES,
  buildSceneTemplate,
  capabilityBoundaryForScene,
  type SceneTemplateId,
} from "./sceneTemplates";
import { validateSceneRule } from "./sceneCompiler";

const EXTENDED: SceneTemplateId[] = ["elderly", "pet", "kitchen", "door_loiter"];

describe("场景模板扩展与能力边界（T09076）", () => {
  it("包含宝宝/作业/门口及老人/宠物/厨房/门口徘徊七个模板", () => {
    expect(SCENE_TEMPLATES.map((item) => item.id)).toEqual([
      "baby",
      "homework",
      "door",
      "elderly",
      "pet",
      "kitchen",
      "door_loiter",
    ]);
    for (const template of SCENE_TEMPLATES) {
      const rule = buildSceneTemplate(template.id, { cameraId: "cam-1", now: 1000 });
      expect(rule.template).toBe(template.id);
      expect(rule.privacy.modelPolicy).toBe("local_only");
      expect(rule.privacy.audio).toBe(false);
      expect(rule.actions.some((action) => action.type === "voice")).toBe(false);
      expect(validateSceneRule(rule).ok).toBe(true);
    }
  });

  it("扩展模板默认低打扰、可暂停（草稿未启用），无语音动作", () => {
    for (const id of EXTENDED) {
      const template = SCENE_TEMPLATES.find((item) => item.id === id)!;
      expect(template.lowDisturbance).toBe(true);
      const rule = buildSceneTemplate(id, { cameraId: "cam-1", now: 2000 });
      expect(rule.enabled).toBe(false);
      expect(rule.decision.cooldownSec).toBeGreaterThanOrEqual(300);
      expect(rule.privacy.retainDays).toBeLessThanOrEqual(3);
      expect(rule.actions).toEqual([
        { type: "notification", severity: rule.decision.severityMap[rule.decision.alertWhen[0]] },
        { type: "snapshot", retainDays: 3 },
      ]);
    }
  });

  it("门口徘徊模板带 60 秒停留时长", () => {
    const rule = buildSceneTemplate("door_loiter", { cameraId: "cam-door", now: 3000 });
    expect(rule.decision.dwellSec).toBe(60);
    expect(rule.decision.alertWhen).toEqual(["door_loiter"]);
    expect(rule.gate.zones).toContain("门口");
    expect(rule.instruction).toContain("60 秒");
  });

  it("每个模板都展示辅助提示能力边界，不出现医疗/安全保证承诺，并保留误报反馈入口说明", () => {
    for (const template of SCENE_TEMPLATES) {
      expect(template.capabilityBoundary).toContain("辅助提示");
      expect(template.capabilityBoundary).toContain("误报");
      expect(template.capabilityBoundary).toMatch(/不|不能/);
      expect(template.capabilityBoundary).not.toMatch(/保证|一定能|100%|治疗|包治/);
      const rule = buildSceneTemplate(template.id, { cameraId: "cam-1" });
      expect(capabilityBoundaryForScene(rule)).toBe(template.capabilityBoundary);
    }
    expect(capabilityBoundaryForScene({ template: "custom" })).toBe(DEFAULT_CAPABILITY_BOUNDARY);
    expect(capabilityBoundaryForScene(undefined)).toBe(DEFAULT_CAPABILITY_BOUNDARY);
  });

  it("重复创建模板会自动生成唯一 sceneId", () => {
    const first = buildSceneTemplate("pet", { cameraId: "cam-1", now: 100 });
    const second = buildSceneTemplate("pet", { cameraId: "cam-1", existing: [first], now: 200 });
    expect(first.sceneId).toBe("scene-pet");
    expect(second.sceneId).toBe("scene-pet-2");
  });
});