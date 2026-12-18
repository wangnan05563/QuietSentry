import type { AiModel } from "./types";

/** 首次开启 AI 值守的 1 屏引导完成标记。 */
export const AI_ONBOARDING_STORAGE_KEY = "quietsentry.ai.onboarded.v1";

export type PrivacyModeKey = "local" | "cloud" | "mixed" | "none";

export interface PrivacySummary {
  key: PrivacyModeKey;
  /** 状态胶囊短文案（随当前模型配置动态变化，不再写死“本地”）。 */
  label: string;
  /** 1 屏引导与状态提示使用的详细说明。 */
  detail: string;
}

export interface SimpleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * 根据已启用模型推导隐私状态：只有本地 / 只有云端 / 两者都有（混合）/ 未配置。
 * 只统计 enabled 的视觉模型；没有视觉模型时回落到全部 enabled 模型。
 */
export function describePrivacyMode(models: Array<Pick<AiModel, "privacy" | "enabled"> & Partial<Pick<AiModel, "kind">>>): PrivacySummary {
  const enabled = models.filter((model) => model.enabled);
  const vision = enabled.filter((model) => model.kind === undefined || model.kind === "vlm");
  const pool = vision.length ? vision : enabled;
  const localCount = pool.filter((model) => model.privacy === "local").length;
  const cloudCount = pool.filter((model) => model.privacy === "cloud").length;
  if (!localCount && !cloudCount) {
    return {
      key: "none",
      label: "未配置可用模型",
      detail: "当前没有启用的模型，开启后 AI 值守无法读取或复核画面；请先在 AI 模型设置中配置模型。",
    };
  }
  if (localCount && cloudCount) {
    return {
      key: "mixed",
      label: "混合 · 本地与云端按场景选择",
      detail: "已同时启用本地与云端模型：场景选择 local_only 时画面不出局域网；选择云端策略时，压缩帧上传前仍会逐次请求确认。",
    };
  }
  if (cloudCount) {
    return {
      key: "cloud",
      label: "云端 · 压缩帧上传前逐次确认",
      detail: "当前使用云端模型：AI 值守会读取并压缩事件帧，上传前每次都会请求确认；不会上传音频或原始录像文件。",
    };
  }
  return {
    key: "local",
    label: "本地 · 画面不出局域网",
    detail: "当前仅启用本地模型：画面只在本机/局域网内交给模型，不会上传云端。",
  };
}

function defaultStorage(): SimpleStorage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const probe = "__quietsentry_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

export function hasCompletedAiOnboarding(storage?: SimpleStorage | null): boolean {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return false;
  try {
    return target.getItem(AI_ONBOARDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markAiOnboardingDone(storage?: SimpleStorage | null): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(AI_ONBOARDING_STORAGE_KEY, "1");
  } catch {
    // 存储失败不阻断开启：本次已在 UI 确认
  }
}

/** 引导文案：读取内容 / 隐私 / 关闭影响（PRD T09069）。 */
export function onboardingCopy(privacy: PrivacySummary): {
  title: string;
  readScope: string;
  privacy: string;
  closeImpact: string;
} {
  return {
    title: "开启 AI 值守前请确认",
    readScope: "读取内容：仅在本机读取摄像头事件画面，用于按场景规则复核；不读取音频，不识别身份，不判断医疗或法律结论。",
    privacy: `隐私与模型：${privacy.detail}`,
    closeImpact: "关闭影响：随时可停止 AI 值守；关闭后不再读取画面，历史观察与反馈只读保留，可继续查看但不可再改；监控与录像不受影响。",
  };
}