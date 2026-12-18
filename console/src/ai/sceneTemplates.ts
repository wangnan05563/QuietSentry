import type { SceneRule, Severity } from "./types";

export type SceneTemplateId = "baby" | "homework" | "door" | "elderly" | "pet" | "kitchen" | "door_loiter";

export interface SceneTemplate {
  id: SceneTemplateId;
  label: string;
  hint: string;
  /** 能力边界：所有模板仅作辅助提示，不得暗示医疗诊断或安全保证。 */
  capabilityBoundary: string;
  /** 低打扰默认：仅通知、无语音、较长冷却。 */
  lowDisturbance: boolean;
  build: (input: { cameraId: string; existing: SceneRule[]; now?: number }) => SceneRule;
}

export const DEFAULT_CAPABILITY_BOUNDARY = "仅作辅助提示，不替代专业判断或独立报警设备。";

const FEEDBACK_HINT = "如遇误报，请在事件卡片点“误报”反馈，便于后续调参。";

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

/** 低打扰默认场景：仅通知 + 短时保留截图，不默认开启语音或云端。 */
function lowDisturbanceRule(input: {
  id: SceneTemplateId;
  label: string;
  instruction: string;
  cameraId: string;
  existing: SceneRule[];
  now?: number;
  alertWhen: string[];
  zones: string[];
  zoneGrid: number[];
  cooldownSec: number;
  severity: Severity;
  events?: Array<"motion" | "human" | "sound">;
  dwellSec?: number;
}): SceneRule {
  const base = baseRule(input);
  return {
    ...withSeverity(
      {
        ...base,
        trigger: { events: input.events ?? ["human", "motion"], schedule: [] },
        gate: {
          ...base.gate,
          zones: input.zones,
          zoneGrid: input.zoneGrid,
          minConfidence: 0.45,
        },
        decision: {
          ...base.decision,
          alertWhen: input.alertWhen,
          severityMap: Object.fromEntries(input.alertWhen.map((label) => [label, input.severity])),
          cooldownSec: input.cooldownSec,
          ...(input.dwellSec !== undefined ? { dwellSec: input.dwellSec } : {}),
        },
      },
      input.severity,
    ),
    privacy: { ...base.privacy, modelPolicy: "local_only", faceBlur: false, retainDays: 3, audio: false },
    actions: [
      { type: "notification", severity: input.severity },
      { type: "snapshot", retainDays: 3 },
    ],
  };
}

/** 七个模板：宝宝看护 / 作业陪伴 / 门口提醒 + 扩展的老人 / 宠物 / 厨房 / 门口徘徊。只生成草稿，保存仍需用户确认。 */
export const SCENE_TEMPLATES: SceneTemplate[] = [
  {
    id: "baby",
    label: "宝宝看护",
    hint: "夜间婴儿床醒来/哭闹",
    capabilityBoundary: `仅作看护辅助提示，不判断健康状况，不能替代成人看护或独立报警设备。${FEEDBACK_HINT}`,
    lowDisturbance: false,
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
    capabilityBoundary: `仅作辅助提示：根据画面线索判断在座/离桌，不识别作业内容、不判对错、不录音。${FEEDBACK_HINT}`,
    lowDisturbance: true,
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
        privacy: { ...rule.privacy, retainDays: 3 },
        actions: [
          { type: "notification", severity: "watch" },
          { type: "snapshot", retainDays: 3 },
        ],
      };
    },
  },
  {
    id: "door",
    label: "门口提醒",
    hint: "门口出现陌生人",
    capabilityBoundary: `仅作门口出现情况的辅助提示，不识别来者身份，不能替代门锁或独立报警设备。${FEEDBACK_HINT}`,
    lowDisturbance: false,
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
  {
    id: "elderly",
    label: "老人看护",
    hint: "起居区长时间未出现或异常姿态辅助提示",
    capabilityBoundary: `仅作起居辅助提示，不判断健康状况，不能替代专业照护、紧急呼叫或独立报警设备。${FEEDBACK_HINT}`,
    lowDisturbance: true,
    build: ({ cameraId, existing, now }) =>
      lowDisturbanceRule({
        id: "elderly",
        label: "老人看护",
        instruction: "提示老人是否长时间未在起居区域出现或出现异常姿态（仅作辅助提示）",
        cameraId,
        existing,
        now,
        alertWhen: ["elder_absence", "elder_unusual_posture"],
        zones: ["起居区"],
        zoneGrid: [6, 7, 10, 11],
        cooldownSec: 600,
        severity: "watch",
        events: ["human", "motion"],
      }),
  },
  {
    id: "pet",
    label: "宠物看护",
    hint: "宠物长时间未活动或频繁叫唤辅助提示",
    capabilityBoundary: `仅作宠物活动辅助提示，不判断健康状况，不能替代宠物看护或专业服务。${FEEDBACK_HINT}`,
    lowDisturbance: true,
    build: ({ cameraId, existing, now }) => {
      const base = lowDisturbanceRule({
        id: "pet",
        label: "宠物看护",
        instruction: "提示宠物是否长时间未在活动区域出现或频繁叫唤（仅作辅助提示）",
        cameraId,
        existing,
        now,
        alertWhen: ["pet_inactive", "pet_bark"],
        zones: ["宠物区"],
        zoneGrid: [4, 5, 8, 9],
        cooldownSec: 600,
        severity: "info",
        events: ["motion", "sound"],
      });
      return { ...base, gate: { ...base.gate, objects: ["pet"] } };
    },
  },
  {
    id: "kitchen",
    label: "厨房提醒",
    hint: "厨房长时间滞留或疑似烟雾辅助提示",
    capabilityBoundary: `仅作厨房活动辅助提示，无法确认是否发生烟火或燃气危险，不能替代专用报警器与现场处置。${FEEDBACK_HINT}`,
    lowDisturbance: true,
    build: ({ cameraId, existing, now }) =>
      lowDisturbanceRule({
        id: "kitchen",
        label: "厨房提醒",
        instruction: "提示厨房是否有人长时间滞留或出现疑似烟雾（仅作辅助提示）",
        cameraId,
        existing,
        now,
        alertWhen: ["kitchen_long_stay", "kitchen_smoke_like"],
        zones: ["厨房"],
        zoneGrid: [4, 5, 8, 9],
        cooldownSec: 600,
        severity: "watch",
        events: ["human", "motion"],
      }),
  },
  {
    id: "door_loiter",
    label: "门口徘徊",
    hint: "门口区域停留/徘徊超过 60 秒",
    capabilityBoundary: `仅作辅助提示：提示门口区域短时间反复出现或停留超过设定时长，不判断来者身份与意图。${FEEDBACK_HINT}`,
    lowDisturbance: true,
    build: ({ cameraId, existing, now }) =>
      lowDisturbanceRule({
        id: "door_loiter",
        label: "门口徘徊",
        instruction: "判断门口是否有人徘徊或停留超过 60 秒（仅作辅助提示）",
        cameraId,
        existing,
        now,
        alertWhen: ["door_loiter"],
        zones: ["门口"],
        zoneGrid: [8, 9, 10, 11],
        cooldownSec: 300,
        severity: "watch",
        events: ["motion", "human"],
        dwellSec: 60,
      }),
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

/** 返回场景模板的能力边界文案；旧场景/自定义场景回落到通用辅助提示边界。 */
export function capabilityBoundaryForScene(scene?: Pick<SceneRule, "template"> | null): string {
  if (!scene?.template) return DEFAULT_CAPABILITY_BOUNDARY;
  return SCENE_TEMPLATES.find((item) => item.id === scene.template)?.capabilityBoundary ?? DEFAULT_CAPABILITY_BOUNDARY;
}