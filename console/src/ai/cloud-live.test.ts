// @ts-nocheck —— 真实云验收脚本使用 Node fs/process；构建产物不需要 Node 类型。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ModelGateway } from "./modelGateway";
import { VlmEngine } from "./vlmEngine";
import type { AiEvent, AiModel, EvidenceFrame, SceneRule } from "./types";

const imagePath = fileURLToPath(new URL("../../../docs/evidence/t08603/device-camera-frame-2026-12-08.jpg", import.meta.url));
const imageUrl = `data:image/jpeg;base64,${readFileSync(imagePath).toString("base64")}`;
const apiKey = process.env.AGNES_API_KEY ?? "";

const model: AiModel = {
  id: "cloud-agnes",
  kind: "vlm",
  baseUrl: "https://apihub.agnes-ai.com/v1",
  model: "agnes-3.0-flash",
  privacy: "cloud",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
  pricePer1kCny: 0.002,
};

const scene: SceneRule = {
  sceneId: "t08605-cloud",
  name: "门口陌生人",
  cameraId: "dev-1",
  instruction: "判断门口是否出现陌生人",
  enabled: true,
  version: 1,
  trigger: { events: ["motion"], schedule: [] },
  gate: { objects: ["person"], zones: ["door"], zoneGrid: [0, 0], minConfidence: 0.4, maxFrames: 2 },
  verify: { instruction: "判断门口是否出现陌生人", negativeExamples: ["快递", "影子"], outputSchema: "ai_observation_v1" },
  decision: { alertWhen: ["stranger"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { stranger: "urgent" } },
  actions: [{ type: "notification", severity: "watch" }],
  privacy: { modelPolicy: "cloud_allowed", faceBlur: false, retainDays: 7, audio: false },
  createdAt: 0,
  updatedAt: 0,
};

const event: AiEvent = { eventId: "e-t08605", deviceId: "dev-1", type: "motion", occurredAt: 0, confidence: 0.8 };
const frames: EvidenceFrame[] = [
  { index: 0, atMs: -1500, purpose: "pre", hash: "a" },
  { index: 1, atMs: 0, purpose: "during", hash: "b" },
];

describe("T08605 真实云 VLM（Agnes）", () => {
  it.skipIf(!apiKey)("未授权时 0 次网络请求；授权后调用 agnes-3.0-flash 并返回结构化观察", async () => {
    const calls: string[] = [];
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      return fetch(input, init);
    }) as typeof fetch;
    const gateway = new ModelGateway([model], { fetchImpl });

    const unauthorized = new VlmEngine(gateway, () => false);
    await expect(
      unauthorized.review({ scene, event, frames, imageUrls: [imageUrl] }),
    ).rejects.toMatchObject({ code: "no_model" });
    expect(calls).toHaveLength(0);

    const authorized = new VlmEngine(gateway, () => true);
    const result = await authorized.review({
      scene,
      event,
      frames,
      imageUrls: [imageUrl],
      apiKey,
    });
    console.log("T08605_CLOUD_RESULT=" + JSON.stringify({
      modelId: result.modelId,
      latencyMs: result.latencyMs,
      costCny: result.costCny,
      raw: result.raw,
      text: result.text,
      requests: calls,
    }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("apihub.agnes-ai.com/v1/chat/completions");
    expect(result.modelId).toBe("cloud-agnes");
    const raw = result.raw as { summary?: string; labels?: string[]; confidence?: number };
    expect(raw.summary).toBeTruthy();
    expect(Array.isArray(raw.labels)).toBe(true);
    expect(raw.confidence).toBeGreaterThan(0);
  }, 90000);
});
