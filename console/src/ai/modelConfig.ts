import type { AiModel } from "./types";

/**
 * AI 模型配置（T08604）：OpenAI 兼容端点的本地持久化。
 * 与 `sceneStore` 同一模式——坏数据回退默认，不让首屏崩溃；密钥仍只走 Credential Manager。
 */
export const AI_MODELS_STORAGE_KEY = "quietsentry.ai.models.v1";

export const DEFAULT_AI_MODELS: AiModel[] = [
  {
    id: "local-vlm",
    kind: "vlm",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5vl:3b",
    privacy: "local",
    capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
    enabled: true,
    pricePer1kCny: 0,
  },
];

export interface ModelStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isAiModel(value: unknown): value is AiModel {
  if (!value || typeof value !== "object") return false;
  const model = value as Partial<AiModel>;
  return (
    typeof model.id === "string" &&
    (model.kind === "vlm" || model.kind === "llm") &&
    typeof model.baseUrl === "string" &&
    typeof model.model === "string" &&
    (model.privacy === "local" || model.privacy === "cloud") &&
    !!model.capabilities &&
    typeof model.capabilities.vision === "boolean" &&
    typeof model.capabilities.maxImages === "number" &&
    typeof model.enabled === "boolean"
  );
}

/** 容错解析：坏数据返回空列表（调用方决定是否回退默认）。 */
export function parseModels(raw: string | null): AiModel[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAiModel);
  } catch {
    return [];
  }
}

export function loadModels(storage?: ModelStorage): AiModel[] {
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return [...DEFAULT_AI_MODELS];
  try {
    const raw = target.getItem(AI_MODELS_STORAGE_KEY);
    if (raw === null) return [...DEFAULT_AI_MODELS];
    const value: unknown = JSON.parse(raw);
    // 坏结构回退默认；显式空数组表示“用户没有配置模型”，保持为空。
    if (!Array.isArray(value)) return [...DEFAULT_AI_MODELS];
    return parseModels(raw);
  } catch {
    return [...DEFAULT_AI_MODELS];
  }
}

export function persistModels(models: AiModel[], storage?: ModelStorage): void {
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return;
  try {
    target.setItem(AI_MODELS_STORAGE_KEY, JSON.stringify(models));
  } catch {
    // 配额或隐私模式不可写时保持内存态；模型配置不影响监控。
  }
}

export function upsertModel(models: AiModel[], incoming: AiModel): AiModel[] {
  return [...models.filter((model) => model.id !== incoming.id), incoming];
}

/** UI 展示用：本地优先的第一个启用 VLM。 */
export function describeActiveModel(models: AiModel[]): string {
  const vlm = models.find((model) => model.enabled && model.kind === "vlm" && model.capabilities.vision);
  if (!vlm) return "尚未配置模型";
  const where = vlm.privacy === "local" ? "本地" : "云端";
  return `${where} · ${vlm.model || vlm.id}`;
}
