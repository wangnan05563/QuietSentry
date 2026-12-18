/** AI 值守领域类型（对应 docs/14-AI增强PRD.md §5 / §8 / §10.4）。 */

export type AiPhase = "off" | "connecting" | "ready" | "analyzing" | "degraded" | "paused";

export type ModelKind = "vlm" | "llm";
export type ModelPrivacy = "local" | "cloud";
export type PrivacyPolicy = "local_only" | "local_preferred" | "cloud_allowed";
export type Severity = "info" | "watch" | "urgent";
export type ObservationState =
  | "queued"
  | "gating"
  | "analyzing"
  | "decided"
  | "stored"
  | "uncertain"
  | "failed";
export type FeedbackType = "correct" | "false_positive" | "missed";

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  jsonMode: boolean;
  maxImages: number;
  contextTokens: number;
}

export interface ModelBudget {
  monthlyCny: number;
  usedCny: number;
}

export interface AiModel {
  id: string;
  kind: ModelKind;
  baseUrl: string;
  model: string;
  privacy: ModelPrivacy;
  capabilities: ModelCapabilities;
  enabled: boolean;
  /** 每 1k tokens 估价（人民币）；本地模型可为 0。 */
  pricePer1kCny?: number;
  budget?: ModelBudget;
}

export interface ScheduleWindow {
  /** 1=周一 … 7=周日。 */
  days: number[];
  /** HH:MM，本地时区。 */
  start: string;
  end: string;
}

export interface SceneTrigger {
  events: Array<"motion" | "human" | "sound">;
  schedule: ScheduleWindow[];
}

export interface ScenePolygonPoint {
  x: number;
  y: number;
}

/** 自由多边形关注区域（归一化坐标 0..1）。 */
export interface ScenePolygon {
  id: string;
  name: string;
  points: ScenePolygonPoint[];
}

export interface SceneGate {
  objects: string[];
  /** 语义区域名，如 crib / playpen / desk。 */
  zones: string[];
  /** 归一化网格索引（4×3 = 0..11）；区域外不送模型。 */
  zoneGrid: number[];
  /** 灵敏度档位 1–5（1 最保守、5 最灵敏），与 minConfidence 映射保持一致。 */
  sensitivity?: number;
  /** 自由多边形区域（可选，与网格可同时使用）。 */
  polygons?: ScenePolygon[];
  minConfidence: number;
  maxFrames: number;
}

export interface SceneVerify {
  instruction: string;
  negativeExamples: string[];
  outputSchema: "ai_observation_v1" | "ai_observation_v2";
}

export interface SceneDecision {
  alertWhen: string[];
  uncertainBelow: number;
  cooldownSec: number;
  /** 可选时长模板（如门口徘徊）：需要持续出现的秒数。 */
  dwellSec?: number;
  severityMap: Record<string, Severity>;
}

export type SceneAction =
  | { type: "notification"; severity: Severity }
  | { type: "snapshot"; retainDays: number }
  | { type: "voice"; text: string };

export interface ScenePrivacy {
  modelPolicy: PrivacyPolicy;
  faceBlur: boolean;
  retainDays: number;
  audio: false;
}

export interface SceneRule {
  sceneId: string;
  name: string;
  cameraId: string;
  template?: string;
  instruction: string;
  enabled: boolean;
  /** 仅充电时启用 AI（T09070）。 */
  chargeOnly?: boolean;
  version: number;
  trigger: SceneTrigger;
  gate: SceneGate;
  verify: SceneVerify;
  decision: SceneDecision;
  actions: SceneAction[];
  privacy: ScenePrivacy;
  createdAt: number;
  updatedAt: number;
}

/** Console 侧收到的事件（Android 只提供事件帧，不跑 VLM）。 */
export interface AiEvent {
  eventId: string;
  deviceId: string;
  type: "motion" | "human" | "sound";
  occurredAt: number;
  confidence: number;
  label?: string;
  snapshotDataUrl?: string;
  clipPath?: string;
  /** 事件所在网格；缺省表示设备未给区域。 */
  zoneGrid?: number[];
  /** 设备端帧哈希，用于 60 秒相似帧去重。 */
  frameHash?: string;
  /** 队列优先级（T09074）：缺省按事件类型/置信度/场景严重度推导；urgent 不会被 info 挤掉。 */
  priority?: Severity;
}

export interface EvidenceFrame {
  index: number;
  atMs: number;
  purpose: "pre" | "during" | "post";
  hash: string;
  ref?: string;
}

/** 模型给出的归一化目标框（0..1，相对画面宽高；分辨率变化时按百分比重映射）。 */
export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  confidence?: number;
}

export interface Observation {
  id: string;
  eventId: string;
  sceneId: string;
  sceneVersion: number;
  modelId: string;
  summary: string;
  /** 统一 VLM Schema v2（与 PRD 对齐）：主体 / 动作 / 模型风险 / 不确定原因。 */
  subject?: string;
  action?: string;
  risk?: Severity;
  uncertainReason?: string;
  /** 输出 schema 版本；旧观察/旧模型响应可能缺省按 v1 处理。 */
  schemaVersion?: "ai_observation_v1" | "ai_observation_v2";
  labels: string[];
  confidence: number;
  severity: Severity;
  state: ObservationState;
  uncertain: boolean;
  evidenceFrames: EvidenceFrame[];
  /** 模型检测框（T09068）；缺省表示模型未给出框。 */
  boxes?: NormalizedBox[];
  latencyMs: number;
  costCny: number;
  createdAt: number;
  /** 校验器打的质量标记（empty_labels / unknown_labels）；正常结果为空。 */
  flags?: string[];
}

export interface AiFeedback {
  id: string;
  observationId: string;
  sceneId: string;
  type: FeedbackType;
  reason?: string;
  note?: string;
  createdAt: number;
  /** 重复更新同一条观察的反馈时刷新（T09065）。 */
  updatedAt?: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  refs: string[];
  at: number;
}
