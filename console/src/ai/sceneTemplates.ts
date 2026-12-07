import type { SceneRule, Severity } from "./types";

export type SceneTemplateId = "baby" | "homework" | "door";

export interface SceneTemplate {
  id: SceneTemplateId;
  label: string;
  hint: string;
  build: (input: { cameraId: string; existing: SceneRule[]; now?: number }) => SceneRule;
}

function uniqueId(base: string, existing: SceneRule[]): string {
  if (!existing.some((scene) => scene.sceneId === base)) return base;
  let index = 2;
  while (existing.some((scene) => scene.sceneId === `${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function baseRule(input: {
  id: SceneTemplateId;
  label: string;
  instruction: string;
  cameraId: string;
  existing: SceneRule[];
  now?: number;
}): SceneRule {
  const now = input.now ?? Date.now();
  return {
    sceneId: uniqueId(`scene-${input.id}`, input.existing),
    name: input.label,
    cameraId: input.cameraId,
    template: input.id,
    instruction: input.instruction,
    enabled: false,
    version: 1,
    trigger: { events: ["human"], schedule: [] },
    gate: {
      objects: ["person"],
      zones: [],
      zoneGrid: [4, 5, 6, 7],
      minConfidence: 0.45,
      maxFrames: 4,
    },
    verify: { instruction: input.instruction, negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: ["target_event"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { target_event: "watch" },
    },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: now,
    updatedAt: now,
  };
}

function withSeverity(rule: SceneRule, severity: Severity): SceneRule {
  return {
    ...rule,
    decision: {
      ...rule.decision,
      severityMap: Object.fromEntries(rule.decision.alertWhen.map((label) => [label, severity])),
    },
    actions: rule.actions.map((action) =>
      action.type === "notification" ? { ...action, severity } : action,
    ),
  };
}

/** 三个 P0 模板：宝宝看护 / 作业陪伴 / 门口提醒。只生成草稿，保存仍需用户确认。 */
export const SCENE_TEMPLATES: SceneTemplate[] = [
  {
    id: "baby",
    label: "宝宝看护",
    hint: "夜间婴儿床醒来/哭闹",
    build: ({ cameraId, existing, now }) => {
      const rule = baseRule({
        id: "baby",
        label: "宝宝看护",
        instruction: "判断宝宝是否在婴儿床内醒来、坐起或哭闹",
        cameraId,
        existing,
        now,
      });
      return {
        ...rule,
        trigger: {
          events: ["human", "sound"],
          schedule: [{ days: [1, 2, 3, 4, 5, 6, 7], start: "20:00", end: "07:00" }],
        },
        gate: { ...rule.gate, zones: ["婴儿床"], zoneGrid: [0, 1, 4, 5], minConfidence: 0.4 },
        decision: {
          ...rule.decision,
          alertWhen: ["baby_awake", "baby_cry"],
          severityMap: { baby_awake: "watch", baby_cry: "watch" },
          cooldownSec: 60,
        },
        actions: [
          { type: "notification", severity: "watch" },
          { type: "snapshot", retainDays: 7 },
        ],
      };
    },
  },
  {
    id: "homework",
    label: "作业陪伴",
    hint: "工作日下午书桌离座",
    build: ({ cameraId, existing, now }) => {
      const rule = baseRule({
        id: "homework",
        label: "作业陪伴",
        instruction: "判断孩子是否离开书桌超过 5 分钟",
        cameraId,
        existing,
        now,
      });
      return {
        ...rule,
        trigger: {
          events: ["human"],
          schedule: [{ days: [1, 2, 3, 4, 5], start: "16:00", end: "21:00" }],
        },
        gate: { ...rule.gate, zones: ["书桌"], zoneGrid: [4, 5, 6, 7] },
        decision: {
          ...rule.decision,
          alertWhen: ["child_left_desk"],
          severityMap: { child_left_desk: "watch" },
          cooldownSec: 300,
        },
        actions: [
          { type: "notification", severity: "watch" },
          { type: "snapshot", retainDays: 7 },
        ],
      };
    },
  },
  {
    id: "door",
    label: "门口提醒",
    hint: "门口出现陌生人",
    build: ({ cameraId, existing, now }) => {
      const rule = baseRule({
        id: "door",
        label: "门口提醒",
        instruction: "判断门口是否出现陌生人",
        cameraId,
        existing,
        now,
      });
      const urgent = withSeverity(
        {
          ...rule,
          trigger: { events: ["motion", "human"], schedule: [] },
          gate: { ...rule.gate, zones: ["门口"], zoneGrid: [8, 9, 10, 11] },
          decision: {
            ...rule.decision,
            alertWhen: ["stranger"],
            severityMap: { stranger: "urgent" },
            cooldownSec: 60,
          },
        },
        "urgent",
      );
      return {
        ...urgent,
        actions: [
          { type: "notification", severity: "urgent" },
          { type: "snapshot", retainDays: 7 },
        ],
      };
    },
  },
];

export function buildSceneTemplate(
  id: SceneTemplateId,
  input: { cameraId: string; existing?: SceneRule[]; now?: number },
): SceneRule {
  const template = SCENE_TEMPLATES.find((item) => item.id === id);
  if (!template) throw new Error(`未知场景模板：${id}`);
  return template.build({ cameraId: input.cameraId, existing: input.existing ?? [], now: input.now });
}
