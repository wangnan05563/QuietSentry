import { describe, expect, it } from "vitest";
import {
  clampSensitivity,
  compileScene,
  confidenceForSensitivity,
  sensitivityForConfidence,
  validateSceneRule,
} from "./sceneCompiler";
import { dryRunScene } from "./dryRun";
import { MemoryKeyValueStorage } from "./persistence";
import {
  listSceneVersions,
  loadSceneHistory,
  rollbackScene,
  upsertScene,
} from "./sceneStore";
import { buildSceneTemplate } from "./sceneTemplates";
import type { SceneRule } from "./types";

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();

function sample(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    ...buildSceneTemplate("door", { cameraId: "1", now: NOW }),
    ...patch,
  };
}

describe("T09070 场景配置项补全与版本回滚", () => {
  it("灵敏度 1–5 与门控置信度双向映射并限制范围", () => {
    expect([1, 2, 3, 4, 5].map(confidenceForSensitivity)).toEqual([0.8, 0.7, 0.6, 0.5, 0.4]);
    expect([1, 2, 3, 4, 5].map((level) => sensitivityForConfidence(confidenceForSensitivity(level)))).toEqual([1, 2, 3, 4, 5]);
    expect(clampSensitivity(0)).toBe(1);
    expect(clampSensitivity(9)).toBe(5);
    expect(clampSensitivity(Number.NaN)).toBe(3);
  });

  it("冷却限制在 30–1800 秒；编译语句按上下限裁剪", () => {
    expect(validateSceneRule(sample({ decision: { ...sample().decision, cooldownSec: 30 } })).ok).toBe(true);
    expect(validateSceneRule(sample({ decision: { ...sample().decision, cooldownSec: 1800 } })).ok).toBe(true);
    const low = validateSceneRule(sample({ decision: { ...sample().decision, cooldownSec: 10 } }));
    expect(low.ok).toBe(false);
    expect(low.errors.join(" ")).toContain("30–1800");
    const high = validateSceneRule(sample({ decision: { ...sample().decision, cooldownSec: 3600 } }));
    expect(high.ok).toBe(false);
    expect(compileScene({ text: "门口有人停留 5 秒就提醒我", cameraId: "1" }).slots.cooldownSec).toBe(30);
    expect(compileScene({ text: "门口有人停留 60 分钟就提醒我", cameraId: "1" }).slots.cooldownSec).toBe(1800);
  });

  it("校验多边形区域与仅充电开关字段", () => {
    const valid = sample({
      chargeOnly: true,
      gate: {
        ...sample().gate,
        sensitivity: 4,
        polygons: [{ id: "p1", name: "门口地垫", points: [{ x: 0.1, y: 0.2 }, { x: 0.6, y: 0.2 }, { x: 0.4, y: 0.8 }] }],
      },
    });
    expect(validateSceneRule(valid)).toEqual({ ok: true, errors: [] });

    const badPoints = sample({
      gate: { ...sample().gate, polygons: [{ id: "p1", name: "坏区域", points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.5 }] }] },
    });
    expect(validateSceneRule(badPoints).errors.join(" ")).toContain("至少需要 3 个顶点");

    const outOfRange = sample({
      gate: { ...sample().gate, polygons: [{ id: "p1", name: "越界", points: [{ x: 0, y: 0 }, { x: 1.2, y: 0 }, { x: 0.5, y: 0.5 }] }] },
    });
    expect(validateSceneRule(outOfRange).errors.join(" ")).toContain("0..1");

    const badSensitivity = sample({ gate: { ...sample().gate, sensitivity: 6 } });
    expect(validateSceneRule(badSensitivity).errors.join(" ")).toContain("1–5");

    const badCharge = { ...sample(), chargeOnly: "yes" } as unknown as SceneRule;
    expect(validateSceneRule(badCharge).errors.join(" ")).toContain("布尔值");
  });

  it("每次保存写入版本快照并可按版本回滚为新版本", () => {
    const storage = new MemoryKeyValueStorage();
    const v1 = sample({ name: "门口初版" });
    let scenes = upsertScene([], v1, { storage });
    expect(scenes[0].version).toBe(1);
    const v2Input: SceneRule = { ...scenes[0], name: "门口改版", gate: { ...scenes[0].gate, sensitivity: 5 } };
    scenes = upsertScene(scenes, v2Input, { storage });
    expect(scenes[0].version).toBe(2);
    const versions = listSceneVersions(scenes[0].sceneId, storage);
    expect(versions.map((item) => item.version)).toEqual([1, 2]);
    expect(versions[0].scene.name).toBe("门口初版");

    const restored = rollbackScene(scenes[0].sceneId, 1, scenes[0].version, storage, NOW + 1000);
    expect(restored).not.toBeNull();
    expect(restored?.name).toBe("门口初版");
    expect(restored?.version).toBe(3);
    expect(listSceneVersions(scenes[0].sceneId, storage).some((item) => item.version === 3)).toBe(true);
    expect(rollbackScene(scenes[0].sceneId, 99, 3, storage)).toBeNull();
    // 每个场景最多保留 20 个快照
    for (let index = 0; index < 25; index += 1) {
      upsertScene(scenes, { ...scenes[0], name: `运行 ${index}` }, { storage });
    }
    expect(listSceneVersions(scenes[0].sceneId, storage).length).toBeLessThanOrEqual(20);
    expect(loadSceneHistory(storage).length).toBeLessThanOrEqual(20);
  });

  it("试运行结果标注使用的场景版本，并与正式规则一致", () => {
    const scene = sample({ version: 3 });
    const result = dryRunScene({
      scene,
      events: [{ eventId: "e1", deviceId: "1", type: "human", occurredAt: NOW - 1000, confidence: 0.8, label: "person", zoneGrid: [8, 9] }],
      now: NOW,
    });
    expect(result.sceneVersion).toBe(3);
    expect(result.sceneId).toBe(scene.sceneId);
  });
});