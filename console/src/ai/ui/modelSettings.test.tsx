// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiModelSettings } from "./AiModelSettings";
import { AiAuditLog } from "../auditLog";
import { AI_BUDGET_STORAGE_KEY, loadBudgetConfig } from "../budget";
import { ModelHealthTracker } from "../modelHealth";
import { AI_MODELS_STORAGE_KEY } from "../modelConfig";
import type { AiModel } from "../types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();

const MODELS: AiModel[] = [
  {
    id: "cloud-agnes",
    kind: "vlm",
    baseUrl: "https://apihub.agnes-ai.cn/v1",
    model: "agnes-3.0-flash",
    privacy: "cloud",
    capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
    enabled: true,
    pricePer1kCny: 0.002,
  },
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

let mounted: { root: ReturnType<typeof createRoot>; container: HTMLDivElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;
  }
  localStorage.removeItem(AI_BUDGET_STORAGE_KEY);
  localStorage.removeItem(AI_MODELS_STORAGE_KEY);
  vi.useRealTimers();
});

function render(node: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted = { root, container };
  return container;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((item) => (item.textContent ?? "").includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  return button as HTMLButtonElement;
}

describe("T09072 设置页成本预算/用量/模型健康", () => {
  it("展示用量、预估费用、模型健康/延迟，超限给出停止云调用提示并可保存预算", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem(AI_MODELS_STORAGE_KEY, JSON.stringify(MODELS));
    localStorage.setItem(AI_BUDGET_STORAGE_KEY, JSON.stringify({ dailyCny: 0.2, monthlyCny: 10 }));
    const audit = new AiAuditLog(() => NOW);
    audit.recordCost("cloud-agnes", 0.25, NOW);
    const health = new ModelHealthTracker();
    health.recordCall("cloud-agnes", { ok: true, latencyMs: 850, at: NOW });
    health.recordProbe("cloud-agnes", true, 120, NOW);

    const onBudgetSaved = vi.fn();
    const container = render(<AiModelSettings auditLog={audit} modelHealth={health} onBudgetSaved={onBudgetSaved} />);

    expect(container.textContent).toContain("模型健康、延迟与成本");
    expect(container.textContent).toContain("健康");
    expect(container.textContent).toContain("850 ms（平均）");
    expect(container.textContent).toContain("调用 1 次 · 成功率 100%");
    expect(container.textContent).toContain("今日用量 ¥0.25 / ¥0.20");
    expect(container.textContent).toContain("本月用量 ¥0.25 / ¥10.00");
    expect(container.textContent).toContain("今日 AI 云预算已达上限");
    expect(container.textContent).toContain("本地模型与监控录像保留");
    expect(container.querySelector("[data-budget-status]")?.getAttribute("data-budget-status")).toBe("daily");

    const dailyInput = container.querySelector('input[aria-label="每日成本上限"]') as HTMLInputElement;
    act(() => setInputValue(dailyInput, "8"));
    act(() => buttonByText(container, "保存预算").click());
    expect(onBudgetSaved).toHaveBeenCalledWith({ dailyCny: 8, monthlyCny: 10 });
    expect(loadBudgetConfig()).toEqual({ dailyCny: 8, monthlyCny: 10 });
    expect(container.textContent).toContain("已保存每日/每月成本上限");
  });

  it("非法预算不保存并提示", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem(AI_MODELS_STORAGE_KEY, JSON.stringify(MODELS));
    const onBudgetSaved = vi.fn();
    const container = render(<AiModelSettings onBudgetSaved={onBudgetSaved} />);
    const monthly = container.querySelector('input[aria-label="每月成本上限"]') as HTMLInputElement;
    act(() => setInputValue(monthly, "-1"));
    act(() => buttonByText(container, "保存预算").click());
    expect(onBudgetSaved).not.toHaveBeenCalled();
    expect(container.textContent).toContain("预算需为不小于 0 的数字");
  });
});