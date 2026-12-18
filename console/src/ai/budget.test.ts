import { describe, expect, it, vi } from "vitest";
import {
  AI_BUDGET_STORAGE_KEY,
  DEFAULT_AI_BUDGET,
  evaluateBudget,
  formatCny,
  loadBudgetConfig,
  parseBudgetConfig,
  saveBudgetConfig,
} from "./budget";
import { GatewayError, ModelGateway } from "./modelGateway";
import { AiRuntime } from "./aiRuntime";
import { AiStateMachine } from "./stateMachine";
import { buildSceneTemplate } from "./sceneTemplates";
import { MemoryKeyValueStorage } from "./persistence";
import type { AiEvent, AiModel, SceneRule } from "./types";

const NOW = new Date(2026, 11, 18, 10, 0, 0).getTime();

const CLOUD_MODEL: AiModel = {
  id: "cloud-agnes",
  kind: "vlm",
  baseUrl: "https://apihub.agnes-ai.cn/v1",
  model: "agnes-3.0-flash",
  privacy: "cloud",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
  pricePer1kCny: 1,
};

const LOCAL_MODEL: AiModel = {
  id: "local-vlm",
  kind: "vlm",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5vl:3b",
  privacy: "local",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
  pricePer1kCny: 0,
};

const okJson = (content: string) =>
  ({
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  }) as unknown as Response;

describe("T09072 AI 成本预算配置与判定", () => {
  it("预算配置持久化、坏数据容错、0 表示不限制", () => {
    const storage = new MemoryKeyValueStorage();
    expect(loadBudgetConfig(storage)).toEqual(DEFAULT_AI_BUDGET);
    saveBudgetConfig({ dailyCny: 2.5, monthlyCny: 30 }, storage);
    expect(loadBudgetConfig(storage)).toEqual({ dailyCny: 2.5, monthlyCny: 30 });
    expect(storage.getItem(AI_BUDGET_STORAGE_KEY)).toBeTruthy();
    expect(parseBudgetConfig("{bad")).toEqual(DEFAULT_AI_BUDGET);
    expect(parseBudgetConfig(JSON.stringify({ dailyCny: -1, monthlyCny: "x" }))).toEqual(DEFAULT_AI_BUDGET);

    const unlimited = evaluateBudget({
      dailyLimitCny: 0,
      monthlyLimitCny: 0,
      dailySpentCny: 999,
      monthlySpentCny: 999,
      estimatedCostCny: 10,
    });
    expect(unlimited.allowed).toBe(true);
    expect(formatCny(0.0021)).toBe("¥0.0021");
  });

  it("每日/每月预算：预计本次调用后超限即拒绝", () => {
    const daily = evaluateBudget({
      dailyLimitCny: 1,
      monthlyLimitCny: 50,
      dailySpentCny: 0.99,
      monthlySpentCny: 0.99,
      estimatedCostCny: 0.02,
    });
    expect(daily).toMatchObject({ allowed: false, scope: "daily" });
    expect(daily.message).toContain("本地模型");

    const monthly = evaluateBudget({
      dailyLimitCny: 10,
      monthlyLimitCny: 5,
      dailySpentCny: 0.1,
      monthlySpentCny: 4.99,
      estimatedCostCny: 0.02,
    });
    expect(monthly).toMatchObject({ allowed: false, scope: "monthly" });
    expect(
      evaluateBudget({
        dailyLimitCny: 1,
        monthlyLimitCny: 5,
        dailySpentCny: 0.1,
        monthlySpentCny: 1,
        estimatedCostCny: 0.02,
      }).allowed,
    ).toBe(true);
  });

  it("网关超限停止云调用、回调通知且不发请求；本地模型不受预算影响", async () => {
    const fetchImpl = vi.fn(async () => okJson('{"summary":"ok"}'));
    const blocked = vi.fn();
    const gateway = new ModelGateway([CLOUD_MODEL, LOCAL_MODEL], {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      budgetConfig: () => ({ dailyCny: 0.0001, monthlyCny: 100 }),
      dailyUsageCny: () => 0,
      monthlyUsageCny: () => 0,
      onBudgetBlocked: blocked,
    });

    await expect(
      gateway.complete(CLOUD_MODEL, { system: "s", user: "u", json: true }),
    ).rejects.toMatchObject({ code: "budget", modelId: "cloud-agnes", budgetScope: "daily" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(blocked).toHaveBeenCalledTimes(1);
    expect(blocked.mock.calls[0][0]).toMatchObject({
      modelId: "cloud-agnes",
      scope: "daily",
      limitCny: 0.0001,
    });

    const localResult = await gateway.complete(LOCAL_MODEL, { system: "s", user: "u", json: false });
    expect(localResult.text).toBe('{"summary":"ok"}');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("月度上限同样拦截并标明 scope=monthly", async () => {
    const fetchImpl = vi.fn();
    const blocked = vi.fn();
    const gateway = new ModelGateway([CLOUD_MODEL], {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      budgetConfig: () => ({ dailyCny: 100, monthlyCny: 0.0001 }),
      dailyUsageCny: () => 0,
      monthlyUsageCny: () => 0,
      onBudgetBlocked: blocked,
    });
    await expect(
      gateway.complete(CLOUD_MODEL, { system: "s", user: "u" }),
    ).rejects.toBeInstanceOf(GatewayError);
    expect(blocked.mock.calls[0][0].scope).toBe("monthly");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("运行时超限通知一次、保持 ready 不降级，随后本地模型仍可产生观察", async () => {
    const cloudScene: SceneRule = {
      ...buildSceneTemplate("door", { cameraId: "1", now: NOW }),
      enabled: true,
      privacy: { ...buildSceneTemplate("door", { cameraId: "1", now: NOW }).privacy, modelPolicy: "cloud_allowed", faceBlur: true },
      gate: { ...buildSceneTemplate("door", { cameraId: "1", now: NOW }).gate, minConfidence: 0.2, maxFrames: 2 },
    };
    const event = (id: number): AiEvent => ({
      eventId: String(id),
      deviceId: "1",
      type: "human",
      occurredAt: NOW,
      confidence: 0.88,
      label: "门口检测到人形",
      snapshotDataUrl: "data:image/jpeg;base64,AAAA",
    });
    let models: AiModel[] = [CLOUD_MODEL];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/models")) return { ok: true } as Response;
      return okJson(
        JSON.stringify({
          subject: "person",
          action: "在门口停留",
          risk: "watch",
          summary: "门口有人在门外停留",
          labels: ["stranger"],
          confidence: 0.9,
          evidence: [0],
          uncertain_reason: "",
        }),
      );
    });
    const machine = new AiStateMachine(() => NOW);
    const onBudgetExceeded = vi.fn();
    const runtime = new AiRuntime({
      machine,
      models: () => models,
      scenes: () => [cloudScene],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
      autoTick: false,
      autoApproveCloud: true,
      apiKey: async () => "sk-test-budget-key",
      budget: () => ({ dailyCny: 0.0001, monthlyCny: 100 }),
      onBudgetExceeded,
    });
    try {
      machine.enable();
      for (let i = 0; i < 80 && machine.phase !== "ready"; i += 1) await new Promise((r) => setTimeout(r, 1));
      expect(machine.phase).toBe("ready");

      runtime.submit(event(1));
      for (let i = 0; i < 120 && onBudgetExceeded.mock.calls.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 1));
      }
      expect(onBudgetExceeded).toHaveBeenCalledTimes(1);
      expect(onBudgetExceeded.mock.calls[0][0]).toMatchObject({ modelId: "cloud-agnes", scope: "daily" });
      expect(onBudgetExceeded.mock.calls[0][0].message).toContain("本地模型");
      expect(runtime.audit.list().some((entry) => entry.action === "ai.budget.blocked")).toBe(true);
      expect(machine.phase).toBe("ready");
      expect(runtime.observations()).toEqual([]);

      // 切换到本地模型后继续处理，预算拦截不影响本地能力。
      models = [LOCAL_MODEL];
      runtime.submit(event(2));
      for (let i = 0; i < 120 && runtime.observations().length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 1));
      }
      expect(runtime.observations()).toHaveLength(1);
      expect(runtime.observations()[0].modelId).toBe("local-vlm");
      expect(onBudgetExceeded).toHaveBeenCalledTimes(1);
      expect(runtime.modelHealth.snapshot(["local-vlm"])[0]).toMatchObject({ calls: 1, successes: 1, status: "healthy" });
    } finally {
      runtime.dispose();
    }
  });
});