import type { SceneRule } from "./types";

/** 场景草稿与启用规则持久化到本机；不随刷新丢失。 */
export const AI_SCENES_STORAGE_KEY = "quietsentry.ai.scenes.v1";
/** 场景版本快照（每次修改保存一份，用于回滚）。 */
export const AI_SCENE_HISTORY_STORAGE_KEY = "quietsentry.ai.sceneHistory.v1";
export const MAX_SCENE_SNAPSHOTS_PER_SCENE = 20;

export interface SceneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SceneVersionSnapshot {
  sceneId: string;
  version: number;
  name: string;
  savedAt: number;
  scene: SceneRule;
}

function isSceneRule(value: unknown): value is SceneRule {
  if (!value || typeof value !== "object") return false;
  const scene = value as Partial<SceneRule>;
  return (
    typeof scene.sceneId === "string" &&
    typeof scene.name === "string" &&
    typeof scene.cameraId === "string" &&
    typeof scene.instruction === "string" &&
    typeof scene.version === "number" &&
    Array.isArray(scene.actions) &&
    !!scene.trigger &&
    typeof scene.trigger === "object" &&
    Array.isArray(scene.trigger.events)
  );
}

function resolveStorage(storage?: SceneStorage): SceneStorage | null {
  if (storage) return storage;
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

/** 容错解析：坏数据或旧结构返回空列表，不让首屏崩掉。 */
export function parseScenes(raw: string | null): SceneRule[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSceneRule);
  } catch {
    return [];
  }
}

export function loadScenes(storage?: SceneStorage): SceneRule[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    return parseScenes(target.getItem(AI_SCENES_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function persistScenes(scenes: SceneRule[], storage?: SceneStorage): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(AI_SCENES_STORAGE_KEY, JSON.stringify(scenes));
  } catch {
    // 配额或隐私模式不可写时保持内存态，不影响编辑。
  }
}

function parseHistory(raw: string | null): SceneVersionSnapshot[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SceneVersionSnapshot =>
        !!item &&
        typeof item === "object" &&
        typeof (item as SceneVersionSnapshot).sceneId === "string" &&
        typeof (item as SceneVersionSnapshot).version === "number" &&
        typeof (item as SceneVersionSnapshot).savedAt === "number" &&
        isSceneRule((item as SceneVersionSnapshot).scene),
    );
  } catch {
    return [];
  }
}

export function loadSceneHistory(storage?: SceneStorage): SceneVersionSnapshot[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    return parseHistory(target.getItem(AI_SCENE_HISTORY_STORAGE_KEY));
  } catch {
    return [];
  }
}

function persistHistory(history: SceneVersionSnapshot[], storage?: SceneStorage): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(AI_SCENE_HISTORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // 存储不可写时忽略历史快照，不影响场景主流程。
  }
}

/** 记录一条版本快照（同 sceneId+version 幂等；每个场景只保留最近 N 个版本）。 */
export function recordSceneSnapshot(scene: SceneRule, storage?: SceneStorage, savedAt = Date.now()): SceneVersionSnapshot[] {
  const history = loadSceneHistory(storage);
  const next: SceneVersionSnapshot = {
    sceneId: scene.sceneId,
    version: scene.version,
    name: scene.name,
    savedAt,
    scene: { ...scene },
  };
  const withoutDuplicate = history.filter(
    (item) => !(item.sceneId === next.sceneId && item.version === next.version),
  );
  const merged = [...withoutDuplicate, next];
  const byScene = new Map<string, SceneVersionSnapshot[]>();
  for (const item of merged) {
    const list = byScene.get(item.sceneId) ?? [];
    list.push(item);
    byScene.set(item.sceneId, list);
  }
  const trimmed: SceneVersionSnapshot[] = [];
  for (const list of byScene.values()) {
    list.sort((left, right) => left.version - right.version);
    trimmed.push(...list.slice(-MAX_SCENE_SNAPSHOTS_PER_SCENE));
  }
  trimmed.sort((left, right) => left.savedAt - right.savedAt);
  persistHistory(trimmed, storage);
  return trimmed;
}

/** 列出某场景的历史快照（按版本升序）。 */
export function listSceneVersions(sceneId: string, storage?: SceneStorage): SceneVersionSnapshot[] {
  return loadSceneHistory(storage)
    .filter((item) => item.sceneId === sceneId)
    .sort((left, right) => left.version - right.version);
}

/**
 * 回滚到指定历史版本：返回快照规则并生成新版本号（>= 当前最大版本 + 1），
 * 不覆盖历史记录（回滚本身也作为新版本保存）。
 */
export function rollbackScene(
  sceneId: string,
  version: number,
  currentVersion: number,
  storage?: SceneStorage,
  now = Date.now(),
): SceneRule | null {
  const snapshot = listSceneVersions(sceneId, storage).find((item) => item.version === version);
  if (!snapshot) return null;
  const maxVersion = listSceneVersions(sceneId, storage).reduce((max, item) => Math.max(max, item.version), 0);
  const nextVersion = Math.max(currentVersion, maxVersion) + 1;
  const restored: SceneRule = {
    ...snapshot.scene,
    version: nextVersion,
    updatedAt: now,
  };
  recordSceneSnapshot(restored, storage, now);
  return restored;
}

export interface UpsertSceneOptions {
  /** 对话创建场景按名称归并；场景卡编辑按 sceneId 归并。 */
  matchByName?: boolean;
  /** 版本快照存储（测试可注入）；缺省 localStorage。 */
  storage?: SceneStorage;
}

/** 新场景落为 v1；同一场景再次保存版本号 +1，并保留首次创建时间与版本快照。 */
export function upsertScene(
  scenes: SceneRule[],
  incoming: SceneRule,
  options: UpsertSceneOptions = {},
): SceneRule[] {
  const existing =
    scenes.find((scene) => scene.sceneId === incoming.sceneId) ??
    (options.matchByName ? scenes.find((scene) => scene.name === incoming.name) : undefined);
  const now = Date.now();
  const next: SceneRule = existing
    ? {
        ...incoming,
        sceneId: existing.sceneId,
        version: existing.version + 1,
        createdAt: existing.createdAt,
        updatedAt: now,
      }
    : {
        ...incoming,
        version: incoming.version || 1,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      };
  if (existing) recordSceneSnapshot(existing, options.storage, now);
  recordSceneSnapshot(next, options.storage, now);
  return [...scenes.filter((scene) => scene.sceneId !== next.sceneId), next];
}