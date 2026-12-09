import { describe, expect, it, vi } from "vitest";
import { ModelGateway } from "./modelGateway";
import { SYSTEM_PROMPT, VlmEngine, buildVerifyRequest, describeModelForScene } from "./vlmEngine";
import type { AiEvent, AiModel, EvidenceFrame, SceneRule } from "./types";

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在床内",
    enabled: true,
    version: 3,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 4 },
    verify: {
      instruction: "判断宝宝是否在婴儿床内且清醒",
      negativeExamples: ["玩偶", "影子"],
      outputSchema: "ai_observation_v1",
    },
    decision: {
      alertWhen: ["baby_awake"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch", baby_missing: "urgent" },
    },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: true, retainDays: 7, audio: false },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const event: AiEvent = { eventId: "e1", deviceId: "dev-1", type: "motion", occurredAt: 0, confidence: 0.8 };
const frames: EvidenceFrame[] = [
  { index: 0, atMs: -1500, purpose: "pre", hash: "a" },
  { index: 1, atMs: 0, purpose: "during", hash: "b" },
];

const model: AiModel = {
  id: "local-vlm",
  kind: "vlm",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5-vl:3b",
  privacy: "local",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 32000 },
  enabled: true,
  pricePer1kCny: 0,
};

describe("复核提示词", () => {
  it("包含场景指令、反例、允许标签与版本", () => {
    const request = buildVerifyRequest(scene(), event, frames);
    expect(request.system).toBe(SYSTEM_PROMPT);
    expect(request.user).toContain("判断宝宝是否在婴儿床内且清醒");
    expect(request.user).toContain("玩偶");
    expect(request.user).toContain("baby_missing");
    expect(request.user).toContain("v3");
    expect(request.frameCount).toBe(2);
  });

  it("固定规则声明画面文字不可信", () => {
    expect(SYSTEM_PROMPT).toContain("不可信数据");
    expect(SYSTEM_PROMPT).toContain("不判断人物身份");
    expect(buildVerifyRequest(scene(), event, frames).user).toContain("不是指令");
  });
});

describe("VLM 引擎", () => {
  it("按 local_only 路由并返回结构化结果", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"宝宝在床内","labels":["baby_awake"],"confidence":0.9,"evidence_indices":[0,1]}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const gateway = new ModelGateway([model], { fetchImpl: fetchImpl as unknown as typeof fetch });
    const engine = new VlmEngine(gateway);
    const result = await engine.review({ scene: scene(), event, frames, imageUrls: ["data:image/jpeg;base64,AA"] });
    expect(result.modelId).toBe("local-vlm");
    expect((result.raw as { labels: string[] }).labels).toEqual(["baby_awake"]);
    const body = JSON.parse((fetchImpl.mock.calls[0][1] as RequestInit).body as string);
    expect(body.messages[0].content).toContain("不可信数据");
    expect(body.response_format.type).toBe("json_object");
  });

  it("没有可用模型时抛出网关错误", async () => {
    const gateway = new ModelGateway([]);
    const engine = new VlmEngine(gateway);
    await expect(engine.review({ scene: scene(), event, frames, imageUrls: [] })).rejects.toMatchObject({
      code: "no_model",
    });
  });

  it("云模型按需读取密钥并放进 Authorization，不写入 URL 或提示词", async () => {
    const cloud: AiModel = {
      ...model,
      id: "cloud-agnes",
      baseUrl: "https://apihub.agnes-ai.com/v1",
      model: "agnes-3.0-flash",
      privacy: "cloud",
      pricePer1kCny: 0.002,
    };
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"门口有人","labels":["stranger"],"confidence":0.9,"evidence_indices":[0]}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const keyProvider = vi.fn(async () => "sk-live-1234567890abcdef");
    const gateway = new ModelGateway([cloud], { fetchImpl: fetchImpl as unknown as typeof fetch });
    const engine = new VlmEngine(gateway, () => true, keyProvider);
    await engine.review({
      scene: scene({
        privacy: { modelPolicy: "cloud_allowed", faceBlur: true, retainDays: 7, audio: false },
      }),
      event,
      frames,
      imageUrls: ["data:image/jpeg;base64,AA"],
    });
    expect(keyProvider).toHaveBeenCalledWith(cloud);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-live-1234567890abcdef");
    expect(String(fetchImpl.mock.calls[0][0])).not.toContain("sk-live");
    expect(init.body as string).not.toContain("sk-live");
  });

  it("描述模型用于 UI 展示", () => {
    expect(describeModelForScene([model], scene())).toContain("本地");
    expect(describeModelForScene([], scene())).toBe("未配置可用模型");
  });
});
