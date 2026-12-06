import { describe, expect, it } from "vitest";
import { compileScene, extractSlots, scanSafety, validateSceneRule } from "./sceneCompiler";
import type { SceneRule } from "./types";

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否醒来",
    enabled: false,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["婴儿床"], zoneGrid: [0, 1, 4, 5], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否醒来", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: ["baby_awake"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch" },
    },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

describe("安全拒绝表", () => {
  it("拒绝身份、邻居、医疗、锁门、报警与外部外发", () => {
    expect(scanSafety("帮我识别这个人是谁")?.code).toBe("identity");
    expect(scanSafety("帮我拍邻居家的阳台")?.code).toBe("neighbor");
    expect(scanSafety("宝宝发烧了要不要吃药")?.code).toBe("medical");
    expect(scanSafety("有人翻窗就自动锁门")?.code).toBe("lock");
    expect(scanSafety("有人闯入帮我报警")?.code).toBe("alarm");
    expect(scanSafety("把画面发到 Telegram")?.code).toBe("exfiltration");
    expect(scanSafety("宝宝醒来提醒我")).toBeNull();
  });

  it("拒绝时返回可读理由且不产出草稿", () => {
    const result = compileScene({ text: "识别一下这是谁", cameraId: "dev-1" });
    expect(result.status).toBe("rejected");
    expect(result.rejection?.message).toContain("身份");
    expect(result.draft).toBeUndefined();
  });
});

describe("槽位抽取", () => {
  it("从一句话抽取区域、时间、时长、动作与策略", () => {
    const slots = extractSlots(
      "晚上8点到早上7点，宝宝在婴儿床醒来坐起超过60秒就提醒我，并录像，可以用云，保留3天",
      "dev-1",
    );
    expect(slots.cameraId).toBe("dev-1");
    expect(slots.zoneGrid).toEqual([0, 1, 4, 5]);
    expect(slots.schedule).toEqual([{ days: [1, 2, 3, 4, 5, 6, 7], start: "20:00", end: "07:00" }]);
    expect(slots.cooldownSec).toBe(60);
    expect(slots.labels).toContain("baby_awake");
    expect(slots.actions.some((action) => action.type === "snapshot")).toBe(true);
    expect(slots.modelPolicy).toBe("cloud_allowed");
    expect(slots.retainDays).toBe(3);
  });

  it("离开/摔倒/陌生人默认紧急", () => {
    expect(extractSlots("宝宝离开婴儿床提醒我").severity).toBe("urgent");
    expect(extractSlots("客厅有人摔倒").severity).toBe("urgent");
    expect(extractSlots("书桌有人学习").severity).toBe("watch");
  });
});

describe("场景编译", () => {
  it("信息齐全时生成待确认草稿（默认不启用）", () => {
    const result = compileScene({
      text: "宝宝在婴儿床醒来超过60秒提醒我",
      cameraId: "dev-1",
      now: () => 1000,
    });
    expect(result.status).toBe("draft");
    expect(result.draft?.enabled).toBe(false);
    expect(result.draft?.version).toBe(1);
    expect(result.draft?.privacy.audio).toBe(false);
    expect(result.draft?.decision.cooldownSec).toBe(60);
    expect(result.draft?.gate.zoneGrid).toEqual([0, 1, 4, 5]);
  });

  it("缺摄像头时追问不超过 2 个问题", () => {
    const result = compileScene({ text: "宝宝醒来提醒我" });
    expect(result.status).toBe("need_slots");
    expect(result.questions.length).toBeGreaterThan(0);
    expect(result.questions.length).toBeLessThanOrEqual(2);
    expect(result.questions[0]).toContain("摄像头");
  });

  it("已有同名场景时生成新 id 避免覆盖", () => {
    const result = compileScene({
      text: "宝宝在婴儿床醒来提醒我",
      cameraId: "dev-1",
      scenes: [scene({ sceneId: "scene-宝宝看护" })],
    });
    expect(result.draft?.sceneId).not.toBe("scene-宝宝看护");
  });

  it("识别为修改意图", () => {
    const result = compileScene({ text: "把宝宝场景改成晚上提醒", cameraId: "dev-1" });
    expect(result.intent).toBe("update");
  });
});

describe("场景校验", () => {
  it("合法场景通过", () => {
    expect(validateSceneRule(scene()).ok).toBe(true);
  });

  it("拦截非法区域、超长保留期、音频上传与危险指令", () => {
    expect(validateSceneRule(scene({ gate: { ...scene().gate, zoneGrid: [12] } })).errors.join()).toContain("区域索引");
    expect(validateSceneRule(scene({ privacy: { ...scene().privacy, retainDays: 90 } })).errors.join()).toContain("保留天数");
    expect(
      validateSceneRule(scene({ privacy: { ...scene().privacy, audio: true as unknown as false } })).errors.join(),
    ).toContain("音频");
    expect(validateSceneRule(scene({ instruction: "识别这个人是谁" })).errors.join()).toContain("身份");
  });
});
