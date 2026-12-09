import { describe, expect, it } from "vitest";
import { testCloudModel } from "./cloudTest";
import type { AiModel } from "./types";

const local: AiModel = {
  id: "local-vlm",
  kind: "vlm",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5vl:3b",
  privacy: "local",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
};

const cloud: AiModel = {
  id: "cloud-agnes",
  kind: "vlm",
  baseUrl: "https://apihub.agnes-ai.com/v1",
  model: "agnes-3.0-flash",
  privacy: "cloud",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
};

describe("云模型连通性测试", () => {
  it("只调用被测云模型，不会被 local-first 路由带到本地端点", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"画面可见","labels":[],"confidence":0.8}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await testCloudModel({
      models: [local, cloud],
      modelId: "cloud-agnes",
      imageUrl: "data:image/jpeg;base64,AAAA",
      apiKey: "sk-test-1234567890",
      gateway: { fetchImpl },
    });

    expect(calls).toEqual(["https://apihub.agnes-ai.com/v1/chat/completions"]);
    expect(result.modelId).toBe("cloud-agnes");
  });
});
