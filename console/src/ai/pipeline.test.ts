import { describe, expect, it } from "vitest";
import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { ObservationStore } from "./observationStore";
import { AiPipeline } from "./pipeline";
import type { AiEvent, SceneRule } from "./types";

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

function scene(): SceneRule {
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
    decision: {
      alertWhen: ["baby_awake"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch" },
    },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function event(id: string, patch: Partial<AiEvent> = {}): AiEvent {
  return {
    eventId: id,
    deviceId: "dev-1",
    type: "motion",
    occurredAt: NOW,
    confidence: 0.9,
    zoneGrid: [1],
    snapshotDataUrl: "data:image/jpeg;base64,AA",
    ...patch,
  };
}

const validRaw = { summary: "宝宝坐起来了", labels: ["baby_awake"], confidence: 0.9, evidence_indices: [0] };

function setup(engineRaw: unknown = validRaw) {
  const audit = new AiAuditLog(() => NOW);
  const store = new ObservationStore(() => NOW);
  const alerts = new AlertPolicy({ now: () => NOW });
  const collector = new EventCollector(() => [scene()], { now: () => NOW });
  const pipeline = new AiPipeline({
    collector,
    engine: {
      async review() {
        return { modelId: "local-vlm", raw: engineRaw, text: JSON.stringify(engineRaw), latencyMs: 800, costCny: 0 };
      },
    },
    store,
    alerts,
    audit,
    now: () => NOW,
  });
  return { pipeline, store, audit, alerts };
}

describe("AI 流水线", () => {
  it("事件 → 观察 → 存储 → 告警 → 审计", async () => {
    const { pipeline, store, audit } = setup();
    expect(pipeline.submit(event("e1")).accepted).toBe(true);
    const outcomes = await pipeline.drain();
    expect(outcomes[0]).toMatchObject({ status: "stored", notify: true, severity: "watch" });
    expect(store.getByEvent("e1")?.summary).toBe("宝宝坐起来了");
    expect(audit.list().some((entry) => entry.action === "ai.observe" && entry.result === "ok")).toBe(true);
  });

  it("结果不合法时失败且不存储", async () => {
    const { pipeline, store } = setup({ summary: "这个人是张三", labels: ["baby_awake"], confidence: 0.9, evidence_indices: [0] });
    pipeline.submit(event("e2"));
    const outcomes = await pipeline.drain();
    expect(outcomes[0].status).toBe("failed");
    expect(store.stats().total).toBe(0);
  });

  it("缺少证据帧时失败", async () => {
    const { pipeline } = setup();
    pipeline.submit(event("e3", { snapshotDataUrl: undefined }));
    const outcomes = await pipeline.drain();
    expect(outcomes[0].reason).toBe("evidence_missing");
  });

  it("未命中场景不入队", () => {
    const { pipeline } = setup();
    const result = pipeline.submit(event("e4", { deviceId: "dev-2" }));
    expect(result.accepted).toBe(false);
    expect(pipeline.size).toBe(0);
  });

  it("队列有界，满时丢弃低优先级事件并审计", () => {
    const { pipeline, audit } = setup();
    const bounded = new AiPipeline({
      collector: new EventCollector(() => [scene()], { now: () => NOW }),
      engine: { async review() { return { modelId: "m", raw: validRaw, text: "", latencyMs: 0, costCny: 0 }; } },
      store: new ObservationStore(() => NOW),
      alerts: new AlertPolicy({ now: () => NOW }),
      audit,
      queueLimit: 1,
      now: () => NOW,
    });
    expect(bounded.submit(event("a")).accepted).toBe(true);
    // T09074：高优先级任务在队列中时，低优先级 info 来件被拒绝，不再挤掉已有任务。
    expect(bounded.submit(event("b", { confidence: 0.45 })).accepted).toBe(false);
    expect(bounded.size).toBe(1);
    expect(bounded.peek()?.event.eventId).toBe("a");
    expect(audit.list().some((entry) => entry.action === "ai.queue.drop")).toBe(true);
    expect(pipeline.size).toBe(0);
  });

  it("隐私暂停丢弃未开始的任务并写审计", () => {
    const { pipeline, audit, store } = setup();
    expect(pipeline.submit(event("p1")).accepted).toBe(true);
    expect(pipeline.submit(event("p2")).accepted).toBe(true);
    expect(pipeline.size).toBe(2);
    expect(pipeline.discard("ai_paused")).toBe(2);
    expect(pipeline.size).toBe(0);
    expect(store.stats().total).toBe(0);
    expect(audit.list().some((entry) => entry.action === "ai.queue.discard")).toBe(true);
  });

  it("shouldContinue 为假时在两条事件之间停下，剩余保留在队列", async () => {
    const { pipeline } = setup();
    pipeline.submit(event("c1"));
    pipeline.submit(event("c2"));
    let calls = 0;
    const outcomes = await pipeline.drain(() => {
      calls += 1;
      return calls <= 1;
    });
    expect(outcomes).toHaveLength(1);
    expect(pipeline.size).toBe(1);
  });
});

