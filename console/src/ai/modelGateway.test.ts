import { describe, expect, it, vi } from "vitest";
import {
  GatewayError,
  ModelGateway,
  isLocalEndpoint,
  routeModel,
  validateEndpoint,
} from "./modelGateway";
import type { AiModel } from "./types";

function model(patch: Partial<AiModel> = {}): AiModel {
  return {
    id: "local-vlm",
    kind: "vlm",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-vl:3b",
    privacy: "local",
    capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 32000 },
    enabled: true,
    pricePer1kCny: 0,
    ...patch,
  };
}

const chatModel = model({
  id: "local-llm",
  kind: "llm",
  model: "qwen2.5:7b",
  capabilities: { vision: false, tools: true, jsonMode: true, maxImages: 0, contextTokens: 32000 },
});

describe("端点合规", () => {
  it("识别本机与局域网地址", () => {
    expect(isLocalEndpoint("http://localhost:11434/v1")).toBe(true);
    expect(isLocalEndpoint("http://127.0.0.1:8080")).toBe(true);
    expect(isLocalEndpoint("http://192.168.1.20:11434")).toBe(true);
    expect(isLocalEndpoint("http://10.1.2.3")).toBe(true);
    expect(isLocalEndpoint("http://172.20.0.5")).toBe(true);
    expect(isLocalEndpoint("http://172.32.0.5")).toBe(false);
    expect(isLocalEndpoint("https://api.openai.com/v1")).toBe(false);
  });

  it("本地模型拒绝公网，云端模型强制 HTTPS", () => {
    expect(validateEndpoint("http://8.8.8.8/v1", "local").ok).toBe(false);
    expect(validateEndpoint("http://localhost:11434/v1", "local").ok).toBe(true);
    expect(validateEndpoint("http://api.example.com/v1", "cloud").ok).toBe(false);
    expect(validateEndpoint("https://api.example.com/v1", "cloud").ok).toBe(true);
    expect(validateEndpoint("not-a-url", "local").ok).toBe(false);
  });
});

describe("模型路由", () => {
  it("local_only 无本地模型直接拒绝", () => {
    const cloud = model({ id: "cloud-vlm", privacy: "cloud", baseUrl: "https://api.example.com/v1" });
    expect(() => routeModel({ task: "verify", policy: "local_only" }, [cloud])).toThrow(GatewayError);
    try {
      routeModel({ task: "verify", policy: "local_only" }, [cloud]);
    } catch (error) {
      expect((error as GatewayError).code).toBe("no_model");
    }
  });

  it("local_preferred 本地优先，本地缺失时按授权回退云", () => {
    const cloud = model({ id: "cloud-vlm", privacy: "cloud", baseUrl: "https://api.example.com/v1" });
    expect(routeModel({ task: "verify", policy: "local_preferred" }, [model(), cloud]).model.id).toBe("local-vlm");
    expect(() => routeModel({ task: "verify", policy: "local_preferred" }, [cloud])).toThrow(GatewayError);
    expect(
      routeModel({ task: "verify", policy: "local_preferred", cloudAuthorized: true }, [cloud]).reason,
    ).toContain("cloud_fallback");
  });

  it("按能力过滤：对话不选 VLM，复核不选纯文本", () => {
    expect(routeModel({ task: "chat", policy: "local_only" }, [model(), chatModel]).model.id).toBe("local-llm");
    expect(routeModel({ task: "verify", policy: "local_only" }, [model(), chatModel]).model.id).toBe("local-vlm");
  });

  it("图片数量超过模型上限不路由", () => {
    const small = model({ capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 2, contextTokens: 8000 } });
    expect(() => routeModel({ task: "verify", policy: "local_only", imageCount: 3 }, [small])).toThrow(GatewayError);
  });

  it("云端点不合规时拒绝路由", () => {
    const bad = model({ id: "bad", privacy: "cloud", baseUrl: "http://api.example.com/v1" });
    try {
      routeModel({ task: "verify", policy: "cloud_allowed", cloudAuthorized: true }, [bad]);
    } catch (error) {
      expect((error as GatewayError).code).toBe("endpoint_blocked");
    }
  });
});

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

const okBody = {
  choices: [{ message: { content: '{"summary":"宝宝在床内","labels":["baby_in_crib"],"confidence":0.92,"evidence_indices":[0,1]}' } }],
};

describe("模型调用", () => {
  it("成功返回 JSON、耗时与成本", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(okBody));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => 100 });
    const result = await gateway.complete(model(), { system: "s", user: "u", json: true });
    expect(result.modelId).toBe("local-vlm");
    expect((result.json as { labels: string[] }).labels).toEqual(["baby_in_crib"]);
    expect(result.attempts).toBe(1);
    expect(result.costCny).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("HTTP 5xx 重试一次后成功", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse(okBody));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    const result = await gateway.complete(model(), { system: "s", user: "u", json: true }, { retryDelayMs: 0 });
    expect(result.attempts).toBe(2);
  });

  it("HTTP 401 归为授权失败且不重试", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 401));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(gateway.complete(model(), { system: "s", user: "u", json: true })).rejects.toMatchObject({
      code: "unauthorized",
      status: 401,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("HTTP 400 归为请求错误，不重试", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 400));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(gateway.complete(model(), { system: "s", user: "u", json: true })).rejects.toMatchObject({
      code: "http_client",
      status: 400,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("429 的 Retry-After 作为退避下限", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429, { "retry-after": "1" }))
      .mockResolvedValueOnce(jsonResponse(okBody));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    const started = Date.now();
    const result = await gateway.complete(model(), { system: "s", user: "u", json: true }, { retryDelayMs: 1 });
    expect(result.attempts).toBe(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  it("总预算耗尽后不再重试", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 500));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(
      gateway.complete(model(), { system: "s", user: "u", json: true }, { retryDelayMs: 1_000, deadlineMs: 10 }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("JSON 非法两次则抛 invalid_json", async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse({ choices: [{ message: { content: "看不懂" } }] })));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(gateway.complete(model(), { system: "s", user: "u", json: true })).rejects.toMatchObject({
      code: "invalid_json",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("超时按本地 20s 中断并重试", async () => {
    const fetchImpl = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(
      gateway.complete(
        model(),
        { system: "s", user: "u", json: true },
        { timeoutMsOverride: 20, maxRetries: 1, retryDelayMs: 0, deadlineMs: 1_000 },
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("预算不足直接拒绝，不发请求", async () => {
    const fetchImpl = vi.fn();
    const poor = model({ pricePer1kCny: 10, budget: { monthlyCny: 1, usedCny: 1 } });
    const gateway = new ModelGateway([poor], { fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(gateway.complete(poor, { system: "s", user: "u" })).rejects.toMatchObject({ code: "budget" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("外部账本优先于 model.budget.usedCny（配置对象每次解析都是新副本）", async () => {
    const fetchImpl = vi.fn();
    const cloud = model({
      id: "cloud-a",
      privacy: "cloud",
      baseUrl: "https://api.example.com/v1",
      pricePer1kCny: 1,
      budget: { monthlyCny: 1, usedCny: 0 },
    });
    let spent = 1;
    const gateway = new ModelGateway([cloud], {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      budgetUsageCny: () => spent,
    });
    await expect(gateway.complete(cloud, { system: "s", user: "u" })).rejects.toMatchObject({ code: "budget" });
    expect(fetchImpl).not.toHaveBeenCalled();

    spent = 0;
    const okGateway = new ModelGateway([cloud], {
      fetchImpl: vi.fn().mockResolvedValue(jsonResponse(okBody)) as unknown as typeof fetch,
      budgetUsageCny: () => spent,
    });
    const result = await okGateway.complete(cloud, { system: "s", user: "u", json: true });
    expect(result.json).toBeTruthy();
    // 有外部账本时不再就地累加，避免与审计台账重复计数。
    expect(cloud.budget?.usedCny).toBe(0);
  });

  it("未注入 fetch 时以 Window 为 this 调用，避免 Illegal invocation", async () => {
    const original = globalThis.fetch;
    const bound = vi.fn(function (this: unknown) {
      // 浏览器里 fetch 必须挂在 Window 上调用；抽成变量后直接调用会 Illegal invocation。
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(jsonResponse({ choices: [{ message: { content: '{"summary":"ok"}' } }] }));
    });
    globalThis.fetch = bound as unknown as typeof fetch;
    try {
      const gateway = new ModelGateway([model()]);
      const result = await gateway.complete(model(), { system: "s", user: "u", json: true });
      expect(result.modelId).toBe("local-vlm");
      expect(bound).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("错误信息脱敏，不泄露密钥", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "bad" }, 502));
    const gateway = new ModelGateway([model()], { fetchImpl: fetchImpl as unknown as typeof fetch });
    try {
      await gateway.complete(model(), { system: "s", user: "u" }, { apiKey: "sk-secret-key-123456" });
    } catch (error) {
      const message = String((error as Error).message);
      expect(message).not.toContain("sk-secret");
    }
  });
});
