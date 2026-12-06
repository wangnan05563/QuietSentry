import { describe, expect, it } from "vitest";
import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { ModelGateway } from "./modelGateway";
import { ObservationStore } from "./observationStore";
import { AiPipeline } from "./pipeline";
import { compileScene } from "./sceneCompiler";
import { AiStateMachine } from "./stateMachine";
import { validateObservation } from "./resultValidator";
import type { AiEvent, AiModel, SceneRule } from "./types";

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "s1",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否醒来",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["crib"], zoneGrid: [0, 1], minConfidence: 0.4, maxFrames: 2 },
    verify: { instruction: "判断宝宝是否醒来", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: { alertWhen: ["baby_awake"], uncertainBelow: 0.6, cooldownSec: 300, severityMap: { baby_awake: "watch" } },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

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

describe("状态机与模型网关联调", () => {
  it("开启 → 健康检查 → 分析 → 回到就绪", async () => {
    const machine = new AiStateMachine(() => NOW);
    const gateway = new ModelGateway([model], {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch,
      now: () => NOW,
    });
    expect(machine.enable()).toBe(true);
    expect(machine.phase).toBe("connecting");
    const { model: routed } = gateway.route({ task: "verify", policy: "local_only", needsJson: true });
    const reply = await gateway.complete(routed, { system: "s", user: "u", json: true });
    expect(reply.json).toEqual({ ok: true });
    expect(machine.healthOk()).toBe(true);
    expect(machine.beginAnalysis()).toBe(true);
    expect(machine.phase).toBe("analyzing");
    expect(machine.canReadFrames()).toBe(true);
    expect(machine.endAnalysis()).toBe(true);
    expect(machine.phase).toBe("ready");
  });

  it("模型超时触发降级并保留退避时间", () => {
    let now = NOW;
    const machine = new AiStateMachine(() => now);
    machine.enable();
    machine.healthOk();
    const failed = machine.healthFail("timeout");
    expect(failed).toBe(true);
    expect(machine.phase).toBe("degraded");
    expect(machine.state.nextRetryAt).toBe(NOW + 2000);
    now += 2000;
    expect(machine.retryIfDue()).toBe(true);
    expect(machine.phase).toBe("connecting");
  });
});

describe("场景编译到告警联调", () => {
  it("一句话草稿 → 合法场景 → 观察 → 首次告警与冷却", () => {
    const compiled = compileScene({ text: "宝宝在婴儿床醒来超过60秒提醒我", cameraId: "dev-1", now: () => NOW });
    expect(compiled.status).toBe("draft");
    const draft = compiled.draft!;
    expect(draft.decision.cooldownSec).toBe(60);

    const frames = [{ index: 0, atMs: 0, purpose: "during" as const, hash: "h" }];
    const validated = validateObservation({
      raw: { summary: "宝宝坐起", labels: ["baby_awake"], confidence: 0.9, evidence_indices: [0] },
      eventId: "e1",
      scene: draft,
      modelId: "local-vlm",
      frames,
      latencyMs: 100,
      costCny: 0,
      now: NOW,
    });
    expect(validated.ok).toBe(true);
    const policy = new AlertPolicy({ now: () => NOW });
    expect(policy.decide(validated.observation!, draft).notify).toBe(true);
    expect(policy.decide(validated.observation!, draft).notify).toBe(false);
  });
});

describe("事件分析全链路与本地性能冒烟", () => {
  it("50 条事件全链路在 5 秒内完成（本地假模型）", async () => {
    const collector = new EventCollector(() => [scene()], { now: () => NOW });
    const store = new ObservationStore(() => NOW);
    const pipeline = new AiPipeline({
      collector,
      engine: {
        async review() {
          return {
            modelId: "local-vlm",
            raw: { summary: "宝宝坐起", labels: ["baby_awake"], confidence: 0.9, evidence_indices: [0] },
            text: "",
            latencyMs: 1,
            costCny: 0,
          };
        },
      },
      store,
      alerts: new AlertPolicy({ now: () => NOW, mergeWindowMs: 0 }),
      audit: new AiAuditLog(() => NOW),
      queueLimit: 50,
      now: () => NOW,
    });

    const started = Date.now();
    for (let i = 0; i < 50; i += 1) {
      const event: AiEvent = {
        eventId: `e-${i}`,
        deviceId: "dev-1",
        type: "motion",
        occurredAt: NOW,
        confidence: 0.9,
        zoneGrid: [1],
        snapshotDataUrl: "data:image/jpeg;base64,AA",
      };
      expect(pipeline.submit(event).accepted).toBe(true);
    }
    const outcomes = await pipeline.drain();
    const elapsed = Date.now() - started;
    expect(outcomes).toHaveLength(50);
    expect(outcomes.every((item) => item.status === "stored")).toBe(true);
    expect(store.stats().total).toBe(50);
    expect(elapsed).toBeLessThan(5000);
  });
});
