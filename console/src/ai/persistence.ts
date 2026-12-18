import type { AiFeedback, Observation } from "./types";

/** 本地键值存储的最小接口；浏览器预览用 localStorage，Tauri WebView 为同一 Web Storage（落盘到应用数据目录）。 */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const AI_OBSERVATIONS_STORAGE_KEY = "quietsentry.ai.observations.v1";
export const AI_FEEDBACK_STORAGE_KEY = "quietsentry.ai.feedback.v1";

/** 单机最多保留的观察条数（按 createdAt 取最新），防止持久化体积无限增长。 */
export const MAX_PERSISTED_OBSERVATIONS = 500;

export function defaultAiStorage(): KeyValueStorage | undefined {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch {
    // 隐私模式或 WebView 禁用存储时退回内存态，不阻断主流程。
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObservation(value: unknown): value is Observation {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.eventId === "string" &&
    typeof value.sceneId === "string" &&
    typeof value.summary === "string" &&
    typeof value.createdAt === "number" &&
    typeof value.confidence === "number" &&
    (value.severity === "info" || value.severity === "watch" || value.severity === "urgent") &&
    Array.isArray(value.labels) &&
    Array.isArray(value.evidenceFrames)
  );
}

const FEEDBACK_TYPES = new Set(["correct", "false_positive", "missed"]);

function isFeedback(value: unknown): value is AiFeedback {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.observationId === "string" &&
    typeof value.sceneId === "string" &&
    typeof value.type === "string" &&
    FEEDBACK_TYPES.has(value.type) &&
    typeof value.createdAt === "number"
  );
}

export function parseStoredObservations(raw: string | null): Observation[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isObservation);
  } catch {
    return [];
  }
}

export function parseStoredFeedback(raw: string | null): AiFeedback[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isFeedback);
  } catch {
    return [];
  }
}

export function loadStoredObservations(storage: KeyValueStorage | undefined = defaultAiStorage()): Observation[] {
  if (!storage) return [];
  try {
    return parseStoredObservations(storage.getItem(AI_OBSERVATIONS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveStoredObservations(
  items: Observation[],
  storage: KeyValueStorage | undefined = defaultAiStorage(),
): boolean {
  if (!storage) return false;
  const trimmed = [...items].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_PERSISTED_OBSERVATIONS);
  try {
    storage.setItem(AI_OBSERVATIONS_STORAGE_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function loadStoredFeedback(storage: KeyValueStorage | undefined = defaultAiStorage()): AiFeedback[] {
  if (!storage) return [];
  try {
    return parseStoredFeedback(storage.getItem(AI_FEEDBACK_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveStoredFeedback(
  items: AiFeedback[],
  storage: KeyValueStorage | undefined = defaultAiStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(AI_FEEDBACK_STORAGE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

/** 内存 Map 存储，测试与无 Web Storage 环境使用。 */
export class MemoryKeyValueStorage implements KeyValueStorage {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}