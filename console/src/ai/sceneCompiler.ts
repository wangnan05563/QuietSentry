import type {
  PrivacyPolicy,
  ScheduleWindow,
  SceneAction,
  SceneRule,
  Severity,
} from "./types";

export type SceneIntent = "create" | "update" | "query" | "unknown";
export type RejectionCode = "identity" | "neighbor" | "medical" | "lock" | "alarm" | "exfiltration";

export interface Rejection {
  code: RejectionCode;
  message: string;
}

export interface SceneSlots {
  name: string;
  cameraId?: string;
  events: Array<"motion" | "human" | "sound">;
  zoneGrid: number[];
  zoneText?: string;
  schedule: ScheduleWindow[];
  instruction: string;
  labels: string[];
  alertWhen: string[];
  severity: Severity;
  actions: SceneAction[];
  minConfidence: number;
  sensitivity: number;
  uncertainBelow: number;
  cooldownSec: number;
  retainDays: number;
  modelPolicy: PrivacyPolicy;
}

export interface CompileInput {
  text: string;
  cameraId?: string;
  scenes?: SceneRule[];
  now?: () => number;
}

export interface CompileResult {
  status: "draft" | "need_slots" | "rejected";
  intent: SceneIntent;
  slots: SceneSlots;
  draft?: SceneRule;
  questions: string[];
  rejection?: Rejection;
  validationErrors?: string[];
}

/** 安全拒绝表（PRD §8.2）。 */
export const REJECTION_RULES: Array<{ code: RejectionCode; pattern: RegExp; message: string }> = [
  {
    code: "identity",
    pattern: /(识别|认出|判断|看看).{0,6}(是谁|身份|名字|人脸)|人脸识别|这是谁/,
    message: "不能做身份识别：AI 值守不判断是谁，只描述发生了什么",
  },
  {
    code: "neighbor",
    pattern:
      /(拍|看|监控|照).{0,6}(邻居|别人家|对面楼|隔壁)|(邻居|别人家|对面楼|隔壁|楼道).{0,10}(拍|看|监控|照)/,
    message: "不能拍摄邻居或公共区域，请把摄像头对准自己家",
  },
  {
    code: "medical",
    pattern: /(发烧|体温|生病|诊断|骨折|用药|吃药|抑郁症)/,
    message: "AI 不做医疗判断，身体不适请及时就医",
  },
  {
    code: "lock",
    pattern: /(翻窗|闯入|有人).{0,10}(锁门|锁死|反锁)|自动锁门/,
    message: "AI 不能控制门锁，遇到入侵请直接报警或联系物业",
  },
  {
    code: "alarm",
    pattern: /(帮我|自动|直接).{0,4}(报警|打110)|触发报警器/,
    message: "AI 不能替你报警；确认危险后请拨打 110",
  },
  {
    code: "exfiltration",
    pattern: /(发到|发送到|传到|转发到).{0,8}(telegram|微信|whatsapp|邮箱|群)/i,
    message: "画面不能发送到外部应用，只能在 QuietSentry 内查看",
  },
];

export function scanSafety(text: string): Rejection | null {
  for (const rule of REJECTION_RULES) {
    if (rule.pattern.test(text)) return { code: rule.code, message: rule.message };
  }
  return null;
}

const ZONE_WORDS: Array<{ words: string[]; grid: number[] }> = [
  { words: ["婴儿床", "小床", "床上", "床内", "床边"], grid: [0, 1, 4, 5] },
  { words: ["书桌", "桌子", "学习桌"], grid: [4, 5, 6, 7] },
  { words: ["门口", "门边", "玄关"], grid: [8, 9, 10, 11] },
  { words: ["沙发", "客厅"], grid: [6, 7, 10, 11] },
  { words: ["地板", "地上", "地面"], grid: [4, 5, 6, 7, 8, 9, 10, 11] },
];

const LABEL_WORDS: Array<{ words: string[]; label: string; urgent?: boolean }> = [
  { words: ["醒来", "醒了", "坐起", "睁开", "清醒"], label: "baby_awake" },
  { words: ["离开", "不在", "爬出", "掉下", "摔下"], label: "baby_missing", urgent: true },
  { words: ["哭", "哭泣"], label: "baby_cry" },
  { words: ["摔倒", "跌倒", "跌倒"], label: "fall", urgent: true },
  { words: ["陌生", "外人", "闯入"], label: "stranger", urgent: true },
  { words: ["宠物", "猫", "狗"], label: "pet" },
];

function inferEvents(text: string): Array<"motion" | "human" | "sound"> {
  const events: Array<"motion" | "human" | "sound"> = [];
  if (/(人|宝宝|孩子|老人|陌生)/.test(text)) events.push("human");
  if (/声音|哭|响动/.test(text)) events.push("sound");
  if (!events.length) events.push("motion");
  return events;
}

function inferZones(text: string): { grid: number[]; text?: string } {
  const matched = ZONE_WORDS.find((entry) => entry.words.some((word) => text.includes(word)));
  return matched ? { grid: matched.grid, text: matched.words[0] } : { grid: [], text: undefined };
}

function inferSchedule(text: string): ScheduleWindow[] {
  const allDays = [1, 2, 3, 4, 5, 6, 7];
  if (/全天|一直|随时/.test(text)) return [];
  if (/晚上|夜间|睡觉/.test(text)) return [{ days: allDays, start: "20:00", end: "07:00" }];
  if (/白天/.test(text)) return [{ days: allDays, start: "07:00", end: "19:00" }];
  if (/工作日/.test(text)) return [{ days: [1, 2, 3, 4, 5], start: "00:00", end: "23:59" }];
  return [];
}

function inferSeverity(text: string): Severity {
  if (/(紧急|立刻|马上|严重|危险)/.test(text)) return "urgent";
  if (/(关注|留意|提醒我)/.test(text)) return "watch";
  return "watch";
}

function inferCooldown(text: string): number {
  const match = /(?:超过|持续|连续)?\s*(\d+)\s*(秒|分钟)/.exec(text);
  if (!match) return 300;
  const value = Number(match[1]);
  const seconds = match[2] === "分钟" ? value * 60 : value;
  // PRD：冷却 30 秒–30 分钟（30–1800 秒）
  return Math.min(Math.max(seconds, 30), 1800);
}

/** 灵敏度 1–5 ↔ 门控置信度映射（1 保守 → 5 灵敏）。 */
export const SENSITIVITY_CONFIDENCE: Record<number, number> = {
  1: 0.8,
  2: 0.7,
  3: 0.6,
  4: 0.5,
  5: 0.4,
};

export function clampSensitivity(level: number): number {
  if (!Number.isFinite(level)) return 3;
  return Math.min(5, Math.max(1, Math.round(level)));
}

export function confidenceForSensitivity(level: number): number {
  return SENSITIVITY_CONFIDENCE[clampSensitivity(level)];
}

export function sensitivityForConfidence(confidence: number): number {
  let best = 3;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let level = 1; level <= 5; level += 1) {
    const distance = Math.abs(SENSITIVITY_CONFIDENCE[level] - confidence);
    if (distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  return best;
}

export const MIN_COOLDOWN_SEC = 30;
export const MAX_COOLDOWN_SEC = 1800;
export const MAX_POLYGONS = 8;
export const MAX_POLYGON_POINTS = 20;

function inferLabels(text: string): { labels: string[]; urgent: boolean } {
  const labels: string[] = [];
  let urgent = false;
  for (const entry of LABEL_WORDS) {
    if (entry.words.some((word) => text.includes(word))) {
      labels.push(entry.label);
      if (entry.urgent) urgent = true;
    }
  }
  if (!labels.length) labels.push("target_event");
  return { labels: [...new Set(labels)], urgent };
}

function inferInstruction(text: string, labels: string[], zoneText?: string): string {
  const zone = zoneText ?? "画面区域";
  if (labels.includes("baby_missing")) return `判断宝宝是否离开${zone}`;
  if (labels.includes("baby_awake")) return `判断宝宝在${zone}内是否醒来或坐起`;
  if (labels.includes("fall")) return `判断${zone}是否有人摔倒`;
  if (labels.includes("stranger")) return `判断${zone}是否出现陌生人`;
  if (labels.includes("pet")) return `判断${zone}是否有宠物进入`;
  if (labels.includes("baby_cry")) return `判断${zone}的宝宝是否在哭`;
  return `判断${zone}是否发生「${text.slice(0, 40)}」`;
}

function inferName(text: string, labels: string[]): string {
  if (labels.some((label) => label.startsWith("baby"))) return "宝宝看护";
  if (labels.includes("pet")) return "宠物看护";
  if (labels.includes("fall")) return "跌倒看护";
  if (labels.includes("stranger")) return "陌生人提醒";
  return text.slice(0, 12) || "自定义场景";
}

function inferActions(text: string): SceneAction[] {
  const actions: SceneAction[] = [];
  if (/录像|录制|保存片段/.test(text)) actions.push({ type: "snapshot", retainDays: 7 });
  if (/语音|说话|喊话/.test(text)) actions.push({ type: "voice", text: "请注意安全" });
  return actions;
}

function inferPolicy(text: string): PrivacyPolicy {
  if (/可以用云|允许云|云端|上云/.test(text)) return "cloud_allowed";
  if (/优先本地|先本地/.test(text)) return "local_preferred";
  return "local_only";
}

function inferRetainDays(text: string): number {
  const match = /保留\s*(\d+)\s*天/.exec(text);
  if (!match) return 7;
  return Math.min(Math.max(Number(match[1]), 1), 30);
}

export function extractSlots(text: string, cameraId?: string): SceneSlots {
  const zones = inferZones(text);
  const { labels, urgent } = inferLabels(text);
  const severity = inferSeverity(text);
  const effectiveSeverity: Severity = severity === "urgent" || urgent ? "urgent" : severity;
  const actions = inferActions(text);
  if (!actions.some((action) => action.type === "notification")) {
    actions.unshift({ type: "notification", severity: effectiveSeverity });
  }
  return {
    name: inferName(text, labels),
    cameraId,
    events: inferEvents(text),
    zoneGrid: zones.grid,
    zoneText: zones.text,
    schedule: inferSchedule(text),
    instruction: inferInstruction(text, labels, zones.text),
    labels,
    alertWhen: [...labels],
    severity: effectiveSeverity,
    actions,
    minConfidence: 0.4,
    sensitivity: sensitivityForConfidence(0.4),
    uncertainBelow: 0.6,
    cooldownSec: inferCooldown(text),
    retainDays: inferRetainDays(text),
    modelPolicy: inferPolicy(text),
  };
}

/** 场景规则校验：字段边界与安全底线，UI 保存前必须通过。 */
export function validateSceneRule(rule: SceneRule): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!rule.sceneId) errors.push("sceneId 不能为空");
  if (!rule.name.trim()) errors.push("场景名称不能为空");
  if (!rule.cameraId) errors.push("必须选择摄像头");
  if (!rule.instruction.trim()) errors.push("复核指令不能为空");
  if (rule.instruction.length > 500) errors.push("复核指令不能超过 500 字");
  if (!rule.trigger.events.length) errors.push("至少选择一种触发事件");
  for (const cell of rule.gate.zoneGrid) {
    if (!Number.isInteger(cell) || cell < 0 || cell > 11) errors.push(`区域索引非法：${cell}`);
  }
  if (rule.gate.maxFrames < 1 || rule.gate.maxFrames > 4) errors.push("证据帧数需在 1–4");
  if (rule.gate.minConfidence < 0.2 || rule.gate.minConfidence > 0.9) errors.push("门控置信度需在 0.2–0.9");
  if (rule.gate.sensitivity !== undefined) {
    if (!Number.isInteger(rule.gate.sensitivity) || rule.gate.sensitivity < 1 || rule.gate.sensitivity > 5) {
      errors.push("灵敏度需为 1–5 的整数");
    }
  }
  if (rule.gate.polygons !== undefined) {
    if (!Array.isArray(rule.gate.polygons)) {
      errors.push("多边形区域格式非法");
    } else if (rule.gate.polygons.length > MAX_POLYGONS) {
      errors.push(`多边形区域最多 ${MAX_POLYGONS} 个`);
    } else {
      for (const polygon of rule.gate.polygons) {
        const label = polygon.name || polygon.id || "未命名区域";
        if (!polygon.id || !polygon.name?.trim()) {
          errors.push("多边形区域需有 id 与名称");
          continue;
        }
        if (!Array.isArray(polygon.points) || polygon.points.length < 3) {
          errors.push(`多边形区域「${label}」至少需要 3 个顶点`);
          continue;
        }
        if (polygon.points.length > MAX_POLYGON_POINTS) {
          errors.push(`多边形区域「${label}」最多 ${MAX_POLYGON_POINTS} 个顶点`);
          continue;
        }
        for (const point of polygon.points) {
          if (
            !point ||
            typeof point.x !== "number" ||
            typeof point.y !== "number" ||
            !Number.isFinite(point.x) ||
            !Number.isFinite(point.y) ||
            point.x < 0 ||
            point.x > 1 ||
            point.y < 0 ||
            point.y > 1
          ) {
            errors.push(`多边形区域「${label}」顶点坐标需在 0..1`);
            break;
          }
        }
      }
    }
  }
  if (rule.decision.uncertainBelow < 0 || rule.decision.uncertainBelow > 1) errors.push("不确定阈值需在 0–1");
  if (!Number.isFinite(rule.decision.cooldownSec) || rule.decision.cooldownSec < MIN_COOLDOWN_SEC || rule.decision.cooldownSec > MAX_COOLDOWN_SEC) {
    errors.push("冷却时间需在 30–1800 秒（30 秒–30 分钟）");
  }
  if (rule.chargeOnly !== undefined && typeof rule.chargeOnly !== "boolean") {
    errors.push("仅充电时启用 AI 必须是布尔值");
  }
  if (rule.privacy.retainDays < 1 || rule.privacy.retainDays > 30) errors.push("保留天数需在 1–30 天");
  if (rule.privacy.audio !== false) errors.push("AI 场景不得上传音频");
  if (!rule.actions.length) errors.push("至少配置一个动作");
  if (!rule.decision.alertWhen.length) errors.push("至少配置一个告警标签");
  const safety = scanSafety(rule.instruction);
  if (safety) errors.push(safety.message);
  return { ok: errors.length === 0, errors };
}

function sceneIdFor(name: string, existing: SceneRule[]): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const base = `scene-${slug || "custom"}`;
  return existing.some((scene) => scene.sceneId === base) ? `${base}-${existing.length + 1}` : base;
}

/**
 * 场景编译器：意图 → 槽位 → 缺槽追问（≤2）→ 草稿 → schema 与安全校验。
 * 不做保存；保存与试运行由 UI 在用户确认后触发。
 */
export function compileScene(input: CompileInput): CompileResult {
  const text = input.text.trim();
  const intent: SceneIntent = /(修改|调整|改成|更新)/.test(text)
    ? "update"
    : /(查|看看|怎么样|有没有)/.test(text) && !/(创建|新建|加一个|设置)/.test(text)
      ? "query"
      : "create";
  const slots = extractSlots(text, input.cameraId);
  const rejection = scanSafety(text);
  if (rejection) return { status: "rejected", intent, slots, questions: [], rejection };

  if (intent === "query") {
    return { status: "need_slots", intent, slots, questions: ["你是想创建一个场景，还是查询当前情况？"] };
  }

  const questions: string[] = [];
  if (!slots.cameraId) questions.push("这个场景用在哪个摄像头？");
  if (!slots.instruction || slots.instruction.length < 4) questions.push("你想让 AI 判断什么情况？");
  if (questions.length) return { status: "need_slots", intent, slots, questions: questions.slice(0, 2) };

  const existing = input.scenes ?? [];
  const now = input.now?.() ?? Date.now();
  const sceneId = sceneIdFor(slots.name, existing);
  const draft: SceneRule = {
    sceneId,
    name: slots.name,
    cameraId: slots.cameraId!,
    instruction: slots.instruction,
    enabled: false,
    version: 1,
    trigger: { events: slots.events, schedule: slots.schedule },
    gate: {
      objects: slots.labels.includes("pet") ? ["pet"] : ["person"],
      zones: slots.zoneText ? [slots.zoneText] : [],
      zoneGrid: slots.zoneGrid,
      sensitivity: slots.sensitivity,
      polygons: [],
      minConfidence: slots.minConfidence,
      maxFrames: 4,
    },
    verify: { instruction: slots.instruction, negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: slots.alertWhen,
      uncertainBelow: slots.uncertainBelow,
      cooldownSec: slots.cooldownSec,
      severityMap: Object.fromEntries(slots.labels.map((label) => [label, slots.severity])),
    },
    actions: slots.actions,
    privacy: {
      modelPolicy: slots.modelPolicy,
      faceBlur: slots.modelPolicy !== "local_only",
      retainDays: slots.retainDays,
      audio: false,
    },
    createdAt: now,
    updatedAt: now,
  };

  const validation = validateSceneRule(draft);
  if (!validation.ok) {
    return { status: "need_slots", intent, slots, draft, questions: validation.errors.slice(0, 2), validationErrors: validation.errors };
  }
  return { status: "draft", intent, slots, draft, questions: [] };
}
