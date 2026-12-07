import { describe, expect, it, vi } from "vitest";
import { AiRuntime } from "./aiRuntime";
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
  } = {},
): { machine: AiStateMachine; runtime: AiRuntime } {
  const machine = new AiStateMachine(() => NOW);
  const runtime = new AiRuntime({
    machine,
    models: overrides.models ?? (() => [MODEL]),
    scenes: () => [scene()],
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
});
