import { describe, expect, it, vi } from "vitest";
import { AiRuntime } from "./aiRuntime";
import type { CloudConsentInfo } from "./aiRuntime";
import { GatewayError } from "./modelGateway";
import type { ReviewEngineLike } from "./pipeline";
import { buildSceneTemplate } from "./sceneTemplates";
import { AiStateMachine } from "./stateMachine";
import { createWorkspaceOrchestrator } from "./workspaceData";
import type { AiEvent, AiModel, Observation, SceneRule } from "./types";
import type { ReviewOutput } from "./vlmEngine";

const NOW = new Date(2026, 11, 8, 10, 0, 0).getTime();

const MODEL: AiModel = {
  id: "local-vlm",
  kind: "vlm",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5vl:3b",
  privacy: "local",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
  pricePer1kCny: 0,
};

function reviewOutput(raw: {
  summary: string;
  labels: string[];
  confidence: number;
  evidence_indices: number[];
}): ReviewOutput {
  return { modelId: "local-vlm", raw, text: JSON.stringify(raw), latencyMs: 120, costCny: 0 };
}

function scene(): SceneRule {
  const base = buildSceneTemplate("door", { cameraId: "1", now: NOW });
  return { ...base, enabled: true, gate: { ...base.gate, minConfidence: 0.2 } };
}

const CLOUD_MODEL: AiModel = {
  id: "cloud-agnes",
  kind: "vlm",
  baseUrl: "https://apihub.agnes-ai.cn/v1",
  model: "agnes-3.0-flash",
  privacy: "cloud",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
  pricePer1kCny: 0.002,
};

function cloudScene(): SceneRule {
  const base = scene();
  return {
    ...base,
    privacy: { ...base.privacy, modelPolicy: "cloud_allowed", faceBlur: true },
    gate: { ...base.gate, maxFrames: 2 },
  };
}

function event(id: number): AiEvent {
  return {
    eventId: String(id),
    deviceId: "1",
    type: "human",
    occurredAt: NOW,
    confidence: 0.88,
    label: "门口检测到人形",
    snapshotDataUrl: "data:image/jpeg;base64,AAAA",
  };
}

const okFetch = vi.fn(async () => ({ ok: true }) as Response);
const failFetch = vi.fn(async () => {
  throw new Error("ECONNREFUSED");
});

async function waitFor(check: () => boolean, tries = 80): Promise<void> {
  for (let index = 0; index < tries; index += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("等待超时");
}

function runtimeWith(
  overrides: {
    engine?: ReviewEngineLike;
    models?: () => AiModel[];
    fetchImpl?: typeof fetch;
    onAlert?: (observation: Observation) => void;
    onCloudConsentRequired?: (info: CloudConsentInfo) => void;
    apiKey?: (model: AiModel) => Promise<string | undefined>;
    autoApproveCloud?: boolean;
    maxConcurrency?: number;
    scene?: SceneRule;
    scenes?: SceneRule[];
  } = {},
): { machine: AiStateMachine; runtime: AiRuntime } {
  const machine = new AiStateMachine(() => NOW);
  const runtime = new AiRuntime({
    machine,
    models: overrides.models ?? (() => [MODEL]),
    scenes: () => overrides.scenes ?? [overrides.scene ?? scene()],
    engine:
      overrides.engine ??
      ({
        review: async () =>
          reviewOutput({ summary: "门口有人在门外停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] }),
      } satisfies ReviewEngineLike),
    fetchImpl: overrides.fetchImpl ?? (okFetch as unknown as typeof fetch),
    now: () => NOW,
    autoTick: false,
    onAlert: overrides.onAlert,
    onCloudConsentRequired: overrides.onCloudConsentRequired,
    apiKey: overrides.apiKey,
    autoApproveCloud: overrides.autoApproveCloud,
    maxConcurrency: overrides.maxConcurrency,
  });
  return { machine, runtime };
}

describe("AI 值守运行时", () => {
  it("开启后对本地端点做真实健康检查，成功后进入 ready", async () => {
    const { machine, runtime } = runtimeWith();
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    expect(okFetch).toHaveBeenCalledWith(
      "http://127.0.0.1:11434/v1/models",
      expect.objectContaining({ method: "GET" }),
    );
    expect(runtime.audit.list()).toEqual([]);
    runtime.dispose();
  });

  it("没有模型时如实降级为 no_model，不产生观察", async () => {
    const { machine, runtime } = runtimeWith({ models: () => [] });
    machine.enable();
    await waitFor(() => machine.phase === "degraded");
    expect(machine.state.lastError).toBe("no_model");
    expect(runtime.observations()).toEqual([]);
    runtime.dispose();
  });

  it("模型不可达时降级，不伪造判断", async () => {
    const { machine, runtime } = runtimeWith({ fetchImpl: failFetch as unknown as typeof fetch });
    machine.enable();
    await waitFor(() => machine.phase === "degraded");
    expect(machine.state.lastError).toBe("model_unreachable");
    expect(runtime.observations()).toEqual([]);
    runtime.dispose();
  });

  it("AI 关闭时拒收事件（不读取画面）", () => {
    const { runtime } = runtimeWith();
    expect(runtime.submit(event(1))).toEqual({ accepted: false, reason: "ai_not_ready" });
    runtime.dispose();
  });

  it("真实事件经完整流水线入库，告警回调、观察列表与对话引用同步", async () => {
    const onAlert = vi.fn();
    const { machine, runtime } = runtimeWith({ onAlert });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    expect(runtime.submit(event(101))).toMatchObject({ accepted: true });
    await waitFor(() => runtime.observations().length === 1);
    const stored = runtime.observations()[0];
    expect(stored.summary).toContain("门口有人在门外停留");
    expect(stored.severity).toBe("urgent");
    expect(stored.uncertain).toBe(false);
    expect(stored.eventId).toBe("101");
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(machine.phase).toBe("ready");

    const conversation = createWorkspaceOrchestrator({
      events: [
        {
          id: 101,
          type: "person",
          title: "门口检测到人形",
          deviceId: 1,
          occurredAt: "今天 10:00",
          occurredAtMs: NOW,
          confidence: 0.88,
        },
      ],
      scenes: [{ sceneId: stored.sceneId, name: "门口提醒", enabled: true }],
      devices: [{ id: 1, name: "门口", state: "online" }],
      onlineCount: 1,
      canReadFrames: () => machine.canReadFrames(),
      observations: runtime.observations(),
      now: () => NOW,
    });
    const reply = await conversation.send("最近的观察结果是什么");
    expect(reply.text).toContain("门口有人在门外停留");
    expect(reply.refs).toContain(`observation:${stored.id}`);
    expect(reply.refs).toContain("event:101");
    runtime.dispose();
  });

  it("隐私暂停时丢弃排队事件并写审计，在途任务完成后不再继续", async () => {
    let release: (() => void) | undefined;
    const engine: ReviewEngineLike = {
      review: () => {
        const raw = { summary: "在途分析完成", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] };
        if (!release) {
          return new Promise<ReviewOutput>((resolve) => {
            release = () => resolve(reviewOutput(raw));
          });
        }
        return Promise.resolve(reviewOutput(raw));
      },
    };
    const { machine, runtime } = runtimeWith({ engine });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(201));
    await waitFor(() => machine.phase === "analyzing");
    runtime.submit(event(202));
    machine.pause();
    expect(runtime.submit(event(203))).toEqual({ accepted: false, reason: "ai_not_ready" });
    release?.();
    await waitFor(() => runtime.observations().length === 1);
    expect(runtime.queueSize()).toBe(0);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.queue.discard")).toBe(true);
    expect(runtime.observations()[0].summary).toBe("在途分析完成");
    runtime.dispose();
  });

  it("云事件先停在逐次授权边界，批准后才调用模型并写审计", async () => {
    const review = vi.fn(async () => ({
      modelId: "cloud-agnes",
      raw: { summary: "门口有人停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] },
      text: "{}",
      latencyMs: 100,
      costCny: 0.002,
    }));
    const consents: CloudConsentInfo[] = [];
    const fetchImpl = vi.fn(async () => ({ ok: true }) as Response);
    const { machine, runtime } = runtimeWith({
      models: () => [CLOUD_MODEL],
      scene: cloudScene(),
      engine: { review },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onCloudConsentRequired: (info) => consents.push(info),
      apiKey: async () => "sk-test-1234567890abcdef",
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://apihub.agnes-ai.cn/v1/models",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer sk-test-1234567890abcdef" }) }),
    );
    runtime.submit(event(301));
    await waitFor(() => consents.length === 1);
    expect(review).not.toHaveBeenCalled();
    expect(consents[0]).toMatchObject({ sceneId: cloudScene().sceneId, modelId: "cloud-agnes", frameCount: 2 });
    expect(runtime.queueSize()).toBe(1);

    expect(runtime.approveCloudOnce()).toBe(true);
    await waitFor(() => runtime.observations().length === 1);
    expect(review).toHaveBeenCalledTimes(1);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.cloud.consent" && entry.result === "ok")).toBe(true);
    runtime.dispose();
  });

  it("拒绝云上传时丢弃队首并审计，不产生观察", async () => {
    const review = vi.fn();
    const consents: CloudConsentInfo[] = [];
    const { machine, runtime } = runtimeWith({
      models: () => [CLOUD_MODEL],
      scene: cloudScene(),
      engine: { review },
      onCloudConsentRequired: (info) => consents.push(info),
      apiKey: async () => "sk-test-1234567890abcdef",
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(302));
    await waitFor(() => consents.length === 1);
    expect(runtime.skipCloudOnce()).toBe(true);
    await waitFor(() => runtime.queueSize() === 0);
    expect(review).not.toHaveBeenCalled();
    expect(runtime.observations()).toEqual([]);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.cloud.deny")).toBe(true);
    runtime.dispose();
  });

  it("全局云授权下单 Console 2 路 VLM 并发", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const review = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gate;
      inFlight -= 1;
      return {
        modelId: "cloud-agnes",
        raw: { summary: "门口有人停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] },
        text: "{}",
        latencyMs: 100,
        costCny: 0.002,
      };
    });
    const secondCameraScene: SceneRule = {
      ...cloudScene(),
      sceneId: "scene-cam-2",
      cameraId: "2",
    };
    const { machine, runtime } = runtimeWith({
      models: () => [CLOUD_MODEL],
      scenes: [cloudScene(), secondCameraScene],
      engine: { review },
      autoApproveCloud: true,
      maxConcurrency: 2,
      apiKey: async () => "sk-test-1234567890abcdef",
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(501));
    runtime.submit({ ...event(502), deviceId: "2" });
    await waitFor(() => maxInFlight === 2);
    release?.();
    await waitFor(() => runtime.observations().length === 2);
    expect(review).toHaveBeenCalledTimes(2);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.cloud.consent")).toBe(false);
    runtime.dispose();
  });

  it("逐次生效：第一条批准后，第二条云事件仍需再次确认", async () => {
    const review = vi.fn(async () => ({
      modelId: "cloud-agnes",
      raw: { summary: "门口有人停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] },
      text: "{}",
      latencyMs: 100,
      costCny: 0.002,
    }));
    const consents: CloudConsentInfo[] = [];
    const { machine, runtime } = runtimeWith({
      models: () => [CLOUD_MODEL],
      scene: cloudScene(),
      engine: { review },
      onCloudConsentRequired: (info) => consents.push(info),
      apiKey: async () => "sk-test-1234567890abcdef",
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(401));
    runtime.submit(event(402));
    await waitFor(() => consents.length === 1);
    runtime.approveCloudOnce();
    await waitFor(() => consents.length === 2);
    expect(review).toHaveBeenCalledTimes(1);
    expect(runtime.observations().length).toBe(1);
    runtime.approveCloudOnce();
    await waitFor(() => runtime.observations().length === 2);
    expect(review).toHaveBeenCalledTimes(2);
    runtime.dispose();
  });

  it("单条事件数据不合格只记录，不把整层 AI 降级", async () => {
    const review = vi.fn(async (input: { event: AiEvent }) => {
      if (input.event.eventId === "401") {
        // 缺 evidence_indices → invalid_result，属于单条事件的数据问题。
        return reviewOutput({ summary: "缺少证据", labels: ["stranger"], confidence: 0.9, evidence_indices: [] });
      }
      return reviewOutput({ summary: "门口有人停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] });
    });
    const { machine, runtime } = runtimeWith({ engine: { review } as unknown as ReviewEngineLike });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(401));
    runtime.submit(event(402));
    await waitFor(() => runtime.observations().length >= 1 && runtime.queueSize() === 0);
    expect(runtime.observations()).toHaveLength(1);
    expect(runtime.observations()[0].eventId).toBe("402");
    // 关键：仍然是 ready，后续摄像头照常处理，而不是 degraded 停摆。
    expect(machine.phase).toBe("ready");
    expect(machine.state.lastError).not.toBe("invalid_result");
    expect(
      runtime.audit.list().some((entry) => entry.action === "ai.observe.skip" && entry.detail?.includes("401:")),
    ).toBe(true);
    runtime.dispose();
  });

  it("链路级失败仍然降级，避免把真故障静默化", async () => {
    const engine: ReviewEngineLike = {
      review: async () => {
        throw new GatewayError("timeout", "模型调用超时（30000ms）");
      },
    };
    const { machine, runtime } = runtimeWith({ engine });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(411));
    await waitFor(() => machine.phase === "degraded");
    expect(machine.state.lastError).toBe("timeout");
    expect(runtime.observations()).toEqual([]);
    runtime.dispose();
  });

  it("dispose 会中断在途复核（暂停/关闭不再等待 30s 超时）", async () => {
    let seen: AbortSignal | undefined;
    const engine: ReviewEngineLike = {
      review: (input) =>
        new Promise<ReviewOutput>((_resolve, reject) => {
          seen = input.signal;
          input.signal?.addEventListener("abort", () => reject(new GatewayError("cancelled", "调用已取消")));
        }),
    };
    const { machine, runtime } = runtimeWith({ engine });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(421));
    await waitFor(() => machine.phase === "analyzing");
    runtime.dispose();
    await waitFor(() => seen?.aborted === true);
    expect(runtime.observations()).toEqual([]);
    expect(machine.phase).not.toBe("degraded");
  });

  it("链路级失败不丢事件：429 事件放回队首，降级恢复后自动重试入库", async () => {
    let calls = 0;
    const review = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new GatewayError("http", "模型端点返回 429", 429);
      return reviewOutput({ summary: "恢复后完成复核", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] });
    });
    const { machine, runtime } = runtimeWith({ engine: { review } as unknown as ReviewEngineLike });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(event(431));
    await waitFor(() => machine.phase === "degraded");
    expect(runtime.queueSize()).toBe(1);
    expect(runtime.observations()).toEqual([]);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.observe.requeue")).toBe(true);

    // 降级后重新走健康检查 → ready → 自动重试队列里保留的事件
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    await waitFor(() => runtime.observations().length === 1);
    expect(review).toHaveBeenCalledTimes(2);
    expect(runtime.observations()[0].eventId).toBe("431");
    expect(runtime.queueSize()).toBe(0);
    runtime.dispose();
  });
});
