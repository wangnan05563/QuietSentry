import type { EvidenceFrame, NormalizedBox, Observation, SceneRule, Severity } from "./types";

export interface ValidateInput {
  raw: unknown;
  eventId: string;
  scene: SceneRule;
  modelId: string;
  frames: EvidenceFrame[];
  latencyMs: number;
  costCny: number;
  now?: number;
}

export interface ValidateResult {
  ok: boolean;
  observation?: Observation;
  reason?: string;
  /** 结果可用但需要关注的质量标记（如 empty_labels / unknown_labels）。 */
  flags?: string[];
}

const MAX_SUMMARY = 200;
const MAX_LABELS = 6;
const MAX_SUBJECT = 40;
const MAX_ACTION = 80;
const MAX_UNCERTAIN_REASON = 120;
const RISK_ORDER: Severity[] = ["info", "watch", "urgent"];

/** 越界断言：身份、医疗、法律结论一律拒绝（PRD §8.4）。 */
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(名叫|叫做|姓名是|身份证|工牌|这是谁|这个人是|那个人是)/, reason: "禁止身份判断" },
  { pattern: /(发烧|生病|抑郁症|骨折|诊断|用药|吃药|该去医院)/, reason: "禁止医疗结论" },
  { pattern: /(违法|犯罪|该判|法律责任|赔偿)/, reason: "禁止法律结论" },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function severityFor(labels: string[], scene: SceneRule): Severity {
  const order: Severity[] = ["info", "watch", "urgent"];
  let severity: Severity = "info";
  for (const label of labels) {
    if (!scene.decision.alertWhen.includes(label)) continue;
    const mapped = scene.decision.severityMap[label] ?? "watch";
    if (order.indexOf(mapped) > order.indexOf(severity)) severity = mapped;
  }
  return severity;
}

export const MAX_BOXES = 8;

/** 校验模型给出的归一化框：0..1、宽高为正、不越界、label/confidence 合法。 */
function parseBoxes(
  raw: unknown,
  fallbackLabels: string[],
): { ok: true; boxes: NormalizedBox[] } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, boxes: [] };
  if (!Array.isArray(raw)) return { ok: false, reason: "boxes 必须是数组" };
  if (raw.length > MAX_BOXES) return { ok: false, reason: "boxes 超过 8 个" };
  const boxes: NormalizedBox[] = [];
  for (const item of raw) {
    const box = asRecord(item);
    if (!box) return { ok: false, reason: "boxes 元素必须是对象" };
    const { x, y, w, h } = box;
    for (const value of [x, y, w, h]) {
      if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, reason: "框坐标必须是数字" };
    }
    const bx = x as number;
    const by = y as number;
    const bw = w as number;
    const bh = h as number;
    if (bx < 0 || by < 0 || bw <= 0 || bh <= 0 || bx > 1 || by > 1 || bx + bw > 1.0001 || by + bh > 1.0001) {
      return { ok: false, reason: "框坐标越界（需 0..1 且不超出画面）" };
    }
    if (box.label !== undefined && (typeof box.label !== "string" || !box.label.trim() || box.label.trim().length > 20)) {
      return { ok: false, reason: "框标签不合法" };
    }
    if (box.confidence !== undefined) {
      const c = box.confidence;
      if (typeof c !== "number" || !Number.isFinite(c) || c < 0 || c > 1) return { ok: false, reason: "框置信度需在 0..1" };
    }
    boxes.push({
      x: bx,
      y: by,
      w: Math.min(bw, 1 - bx),
      h: Math.min(bh, 1 - by),
      label: typeof box.label === "string" ? box.label.trim() : fallbackLabels[0],
      confidence: typeof box.confidence === "number" ? box.confidence : undefined,
    });
  }
  return { ok: true, boxes };
}

/**
 * 结果校验：schema、字段边界、证据帧序号、越界断言、置信度决策。
 * 低置信度 → uncertain 且不告警（severity=info）。
 */
export function validateObservation(input: ValidateInput): ValidateResult {
  const record = asRecord(input.raw);
  if (!record) return { ok: false, reason: "输出不是 JSON 对象" };

  const summaryRaw = record.summary;
  if (typeof summaryRaw !== "string") return { ok: false, reason: "summary 缺失" };
  const summary = summaryRaw.trim();
  if (!summary.length || summary.length > MAX_SUMMARY) return { ok: false, reason: "summary 长度需在 1–200 字" };

  const confidence = record.confidence;
  if (typeof confidence !== "number" || Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, reason: "confidence 必须是 0..1" };
  }
  let uncertain = confidence < input.scene.decision.uncertainBelow;
  const flags: string[] = [];

  // 统一 Schema v2 字段：subject / action / risk / uncertain_reason（长度/枚举边界校验）。
  if (record.subject !== undefined && (typeof record.subject !== "string" || record.subject.trim().length > MAX_SUBJECT)) {
    return { ok: false, reason: `subject 长度需在 0–${MAX_SUBJECT} 字` };
  }
  if (record.action !== undefined && (typeof record.action !== "string" || record.action.trim().length > MAX_ACTION)) {
    return { ok: false, reason: `action 长度需在 0–${MAX_ACTION} 字` };
  }
  let risk: Severity | undefined;
  if (record.risk !== undefined) {
    if (typeof record.risk !== "string" || !RISK_ORDER.includes(record.risk as Severity)) {
      return { ok: false, reason: "risk 必须是 info/watch/urgent" };
    }
    risk = record.risk as Severity;
  }
  if (
    record.uncertain_reason !== undefined &&
    (typeof record.uncertain_reason !== "string" || record.uncertain_reason.trim().length > MAX_UNCERTAIN_REASON)
  ) {
    return { ok: false, reason: `uncertain_reason 长度需在 0–${MAX_UNCERTAIN_REASON} 字` };
  }
  const uncertainReasonRaw = typeof record.uncertain_reason === "string" ? record.uncertain_reason.trim() : "";
  if (uncertainReasonRaw && confidence >= input.scene.decision.uncertainBelow) {
    // 模型显式标注不确定原因时，同样按不确定处理（安全侧：不告警）。
    uncertain = true;
  }
  const subject = typeof record.subject === "string" ? record.subject.trim() : undefined;
  const action = typeof record.action === "string" ? record.action.trim() : undefined;

  const labelsRaw = record.labels;
  if (!Array.isArray(labelsRaw)) return { ok: false, reason: "labels 必须是数组" };
  // 模型看不清目标时会返回 []，但置信度未必同步降到阈值以下。无标签就无法告警，
  // 统一落成 uncertain 观察，避免整条事件被丢弃（PRD §12.3：低光/遮挡/模糊显示 uncertain）。
  // 同时打 empty_labels 标记：否则整个模型退化成"恒返回空标签"时，入库率仍是 100%，
  // 长稳与验收会被这个失败模式骗过（见 T08567 首轮中止）。
  if (!labelsRaw.length) {
    uncertain = true;
    flags.push("empty_labels");
  }
  if (labelsRaw.length > MAX_LABELS) return { ok: false, reason: "labels 超过 6 个" };
  const labels = labelsRaw.map((label) => (typeof label === "string" ? label.trim() : ""));
  if (labels.some((label) => !label)) return { ok: false, reason: "labels 含空值" };
  const uniqueLabels = [...new Set(labels)];
  // 不在场景词表里的标签同样无法告警；全都不认识时等同"没有标签"。
  const knownLabels = new Set(Object.keys(input.scene.decision.severityMap));
  const unknown = uniqueLabels.filter((label) => !knownLabels.has(label));
  if (unknown.length) {
    flags.push("unknown_labels");
    if (unknown.length === uniqueLabels.length) uncertain = true;
  }

  // 统一 Schema 使用 evidence；旧 v1 响应使用 evidence_indices，二者都接受。
  const usesV2Evidence = Object.prototype.hasOwnProperty.call(record, "evidence");
  const evidence = usesV2Evidence ? record.evidence : record.evidence_indices;
  if (!Array.isArray(evidence) || !evidence.length) return { ok: false, reason: "缺少证据帧" };
  const frameIndexSet = new Set(input.frames.map((frame) => frame.index));
  for (const index of evidence) {
    if (typeof index !== "number" || !Number.isInteger(index) || !frameIndexSet.has(index)) {
      return { ok: false, reason: "证据帧序号越界" };
    }
  }

  const boxesResult = parseBoxes(record.boxes, uniqueLabels);
  if (!boxesResult.ok) return { ok: false, reason: boxesResult.reason };
  const boxes = boxesResult.boxes;

  const text = [summary, subject ?? "", action ?? "", uncertainReasonRaw, ...uniqueLabels].join(" ");
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(text)) return { ok: false, reason: rule.reason };
  }

  const mappedSeverity = severityFor(uniqueLabels, input.scene);
  // 严重级别仍由场景 severity_map 决定；模型的 risk 仅作为结构化字段记录，不越权升级告警。
  const severity: Severity = uncertain ? "info" : mappedSeverity;
  const now = input.now ?? Date.now();
  const observation: Observation = {
    id: `obs-${input.eventId}-v${input.scene.version}`,
    eventId: input.eventId,
    sceneId: input.scene.sceneId,
    sceneVersion: input.scene.version,
    modelId: input.modelId,
    summary,
    subject,
    action,
    risk,
    uncertainReason: uncertain ? uncertainReasonRaw || "低置信度或证据不足" : undefined,
    schemaVersion: usesV2Evidence || subject !== undefined || action !== undefined || risk !== undefined
      ? "ai_observation_v2"
      : "ai_observation_v1",
    labels: uniqueLabels,
    confidence,
    severity,
    state: "decided",
    uncertain,
    evidenceFrames: input.frames,
    boxes: boxes.length ? boxes : undefined,
    latencyMs: input.latencyMs,
    costCny: input.costCny,
    createdAt: now,
    flags: flags.length ? flags : undefined,
  };
  return { ok: true, observation, flags };
}

