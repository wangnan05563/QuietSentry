import type { GatewayDeps } from "./modelGateway";
import { ModelGateway } from "./modelGateway";
import type { AiEvent, AiModel, EvidenceFrame, SceneRule } from "./types";
import { VlmEngine } from "./vlmEngine";

export interface CloudModelTestInput {
  models: AiModel[];
  modelId: string;
  imageUrl: string;
  apiKey: string;
  now?: () => number;
  gateway?: GatewayDeps;
}

export interface CloudModelTestResult {
  modelId: string;
  text: string;
  latencyMs: number;
  costCny: number;
}

/** 与真实流水线相同的场景结构；只是单事件、单帧，用于设置页连通性测试。 */
export function buildCloudTestScene(now = Date.now()): SceneRule {
  return {
    sceneId: "cloud-model-test",
    name: "云模型连通性测试",
    cameraId: "console",
    instruction: "确认画面可见并给出简短描述",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: [], zones: [], zoneGrid: [], minConfidence: 0.1, maxFrames: 1 },
    verify: {
      instruction: "用一句话描述画面；不判断身份，不做医疗或法律结论。",
      negativeExamples: [],
      outputSchema: "ai_observation_v1",
    },
    decision: { alertWhen: [], uncertainBelow: 0.6, cooldownSec: 60, severityMap: {} },
    actions: [],
    privacy: { modelPolicy: "cloud_allowed", faceBlur: true, retainDays: 0, audio: false },
    createdAt: now,
    updatedAt: now,
  };
}

function buildEvent(now: number): AiEvent {
  return {
    eventId: `cloud-test-${now}`,
    deviceId: "console",
    type: "motion",
    occurredAt: now,
    confidence: 0.5,
    label: "云模型连通性测试",
  };
}

const TEST_FRAME: EvidenceFrame = { index: 0, atMs: 0, purpose: "during", hash: "cloud-test" };

/**
 * 走生产版 ModelGateway + VlmEngine：HTTPS 校验、超时、JSON 解析与密钥脱敏都复用；
 * 不经过流水线队列，避免测试事件进入观察库。
 */
export async function testCloudModel(input: CloudModelTestInput): Promise<CloudModelTestResult> {
  const now = input.now ?? Date.now;
  const model = input.models.find(
    (item) => item.id === input.modelId && item.privacy === "cloud" && item.enabled && item.kind === "vlm",
  );
  if (!model) throw new Error("云模型未配置或未启用");
  if (!input.apiKey) throw new Error("该云模型没有已保存的 API Key");
  // 连通性测试必须打到被测云模型本身：若把全量模型列表交给路由，
  // local-first 策略会先选本地模型，测试就变成 Ollama 探测而不是云端探测。
  const gateway = new ModelGateway([model], { ...input.gateway, now });
  const engine = new VlmEngine(gateway, () => true, async () => input.apiKey);
  const startedAt = now();
  const result = await engine.review({
    scene: buildCloudTestScene(startedAt),
    event: buildEvent(startedAt),
    frames: [TEST_FRAME],
    imageUrls: [input.imageUrl],
    apiKey: input.apiKey,
    cloudAuthorized: true,
  });
  return {
    modelId: result.modelId,
    text: result.text,
    latencyMs: result.latencyMs,
    costCny: result.costCny,
  };
}
