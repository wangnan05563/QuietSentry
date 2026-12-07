import type { SceneRule } from "./types";

/** 场景草稿与启用规则持久化到本机；不随刷新丢失。 */
export const AI_SCENES_STORAGE_KEY = "quietsentry.ai.scenes.v1";

export interface SceneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return [];
  try {
    return parseScenes(target.getItem(AI_SCENES_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function persistScenes(scenes: SceneRule[], storage?: SceneStorage): void {
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return;
  try {
    target.setItem(AI_SCENES_STORAGE_KEY, JSON.stringify(scenes));
  } catch {
    // 配额或隐私模式不可写时保持内存态，不影响编辑。
  }
}

export interface UpsertSceneOptions {
  /** 对话创建场景按名称归并；场景卡编辑按 sceneId 归并。 */
  matchByName?: boolean;
}

/** 新场景落为 v1；同一场景再次保存版本号 +1，并保留首次创建时间。 */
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
  return [...scenes.filter((scene) => scene.sceneId !== next.sceneId), next];
}
