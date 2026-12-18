/**
 * AI 云成本预算配置与判定（PRD AI-FR-09 / T09072）。
 * 每日/每月上限本地持久化；0 表示不限制。超限仅停止云调用，本地模型与监控不受影响。
 */
export interface AiBudgetConfig {
  dailyCny: number;
  monthlyCny: number;
}

export const AI_BUDGET_STORAGE_KEY = "quietsentry.ai.budget.v1";
export const DEFAULT_AI_BUDGET: AiBudgetConfig = { dailyCny: 5, monthlyCny: 50 };
const MAX_BUDGET_CNY = 1_000_000;

export interface BudgetStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type BudgetScope = "daily" | "monthly";

export interface BudgetBlockedInfo {
  modelId: string;
  scope: BudgetScope;
  spentCny: number;
  limitCny: number;
  estimatedCostCny: number;
  message: string;
}

export interface BudgetEvaluationInput {
  dailyLimitCny: number;
  monthlyLimitCny: number;
  dailySpentCny: number;
  monthlySpentCny: number;
  estimatedCostCny: number;
}

export interface BudgetEvaluation {
  allowed: boolean;
  scope?: BudgetScope;
  limitCny: number;
  spentCny: number;
  message?: string;
}

function normalizeAmount(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(MAX_BUDGET_CNY, Math.round(n * 10000) / 10000);
}

export function normalizeBudgetConfig(input: unknown): AiBudgetConfig {
  if (!input || typeof input !== "object") return { ...DEFAULT_AI_BUDGET };
  const raw = input as Partial<AiBudgetConfig>;
  return {
    dailyCny: normalizeAmount(raw.dailyCny, DEFAULT_AI_BUDGET.dailyCny),
    monthlyCny: normalizeAmount(raw.monthlyCny, DEFAULT_AI_BUDGET.monthlyCny),
  };
}

export function parseBudgetConfig(raw: string | null): AiBudgetConfig {
  if (!raw) return { ...DEFAULT_AI_BUDGET };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_AI_BUDGET };
    return normalizeBudgetConfig(parsed);
  } catch {
    return { ...DEFAULT_AI_BUDGET };
  }
}

export function loadBudgetConfig(storage?: BudgetStorage): AiBudgetConfig {
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return { ...DEFAULT_AI_BUDGET };
  try {
    return parseBudgetConfig(target.getItem(AI_BUDGET_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_AI_BUDGET };
  }
}

export function saveBudgetConfig(config: AiBudgetConfig, storage?: BudgetStorage): AiBudgetConfig {
  const normalized = normalizeBudgetConfig(config);
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return normalized;
  try {
    target.setItem(AI_BUDGET_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // 配额/隐私模式不可写时保持内存态，不阻断设置页。
  }
  return normalized;
}

/** 预算判定：预计本次调用后超过任一上限（上限 0=不限制）即拒绝云调用。 */
export function evaluateBudget(input: BudgetEvaluationInput): BudgetEvaluation {
  const { dailyLimitCny, monthlyLimitCny, dailySpentCny, monthlySpentCny, estimatedCostCny } = input;
  const dailySpent = Math.max(0, dailySpentCny);
  const monthlySpent = Math.max(0, monthlySpentCny);
  const cost = Math.max(0, estimatedCostCny);
  if (dailyLimitCny > 0 && dailySpent + cost > dailyLimitCny) {
    return {
      allowed: false,
      scope: "daily",
      limitCny: dailyLimitCny,
      spentCny: dailySpent,
      message: `今日 AI 云预算已达上限（¥${dailySpent.toFixed(4)} / ¥${dailyLimitCny.toFixed(2)}），已停止云调用；本地模型与监控录像不受影响，可在设置页调整预算。`,
    };
  }
  if (monthlyLimitCny > 0 && monthlySpent + cost > monthlyLimitCny) {
    return {
      allowed: false,
      scope: "monthly",
      limitCny: monthlyLimitCny,
      spentCny: monthlySpent,
      message: `本月 AI 云预算已达上限（¥${monthlySpent.toFixed(4)} / ¥${monthlyLimitCny.toFixed(2)}），已停止云调用；本地模型与监控录像不受影响，可在设置页调整预算。`,
    };
  }
  return { allowed: true, limitCny: 0, spentCny: 0 };
}

/** 展示用金额格式（小额保留 4 位，避免预算/用量显示为 0.00）。 */
export function formatCny(value: number): string {
  if (!Number.isFinite(value)) return "¥0.00";
  return value > 0 && value < 0.01 ? `¥${value.toFixed(4)}` : `¥${value.toFixed(2)}`;
}