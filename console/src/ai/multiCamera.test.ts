import { describe, expect, it } from "vitest";
import { AiRuntime } from "./aiRuntime";
import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { ObservationStore } from "./observationStore";
import { AiPipeline } from "./pipeline";
import type { ReviewEngineLike } from "./pipeline";
import { buildSceneTemplate } from "./sceneTemplates";
import { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiModel, SceneRule } from "./types";

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;

function makeScene(cameraId: string, now = NOW): SceneRule {
  const base = buildSceneTemplate("door", { cameraId, now });
  return { ...base, enabled: true, gate: { ...base.gate, minConfidence: 0.2 } };
}

function makeEvent(id: string, deviceId: string, occurredAt = NOW): AiEvent {
  return {
    eventId: id,
    deviceId,
    type: "human",
    occurredAt,
    confidence: 0.9,
    label: "门口检测到人形",
    snapshotDataUrl: "data:image/jpeg;base64,AAAA",
  };
}

function makePipeline(engine: ReviewEngineLike, opts: { queueLimit?: number } = {}) {
  const audit = new AiAuditLog(() => NOW);
  const scenes = [makeScene("1"), makeScene("2")];
  const pipeline = new AiPipeline({
    collector: new EventCollector(() => scenes, { now: () => NOW }),
    engine,
    store: new ObservationStore(() => NOW),
    alerts: new AlertPolicy({ now: () => NOW }),
    audit,
    now: () => NOW,
    queueLimit: opts.queueLimit,
  });
  return { pipeline, audit };
}

const okRaw = {
  modelId: "local-vlm",
  raw: { summary: "门口有陌生人停留", labels: ["stranger"], confidence: 0.9, evidence_indices: [0] },
  text: "{}",
  latencyMs: 10,
  costCny: 0,
};

async function waitFor(check: () => boolean, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("等待超时");
}

describe("多摄像头并发与优先级队列（T09074）", () => {
  it("每摄像头严格串行：同一摄像头两事件不会同时进入模型", async () => {
    let calls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pipeline } = makePipeline({
      async review() {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await gate;
        inFlight -= 1;
        return okRaw;
      },
    });
    pipeline.submit(makeEvent("a1", "1"));
    pipeline.submit(makeEvent("a2", "1"));
    const first = pipeline.drainBatch(2);
    await waitFor(() => calls === 1);
    expect(maxInFlight).toBe(1);
    release();
    await first;
    const second = await pipeline.drainBatch(2);
    expect(calls).toBe(2);
    expect(second[0]).toMatchObject({ status: "stored", eventId: "a2" });
    expect(pipeline.size).toBe(0);
  });

  it("全局并发 2：不同摄像头事件可并行处理", async () => {
    let calls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pipeline } = makePipeline({
      async review() {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await gate;
        inFlight -= 1;
        return okRaw;
      },
    });
    pipeline.submit(makeEvent("c1", "1"));
    pipeline.submit(makeEvent("c2", "2"));
    const pending = pipeline.drainBatch(2);
    await waitFor(() => calls === 2);
    expect(maxInFlight).toBe(2);
    release();
    const outcomes = await pending;
    expect(outcomes).toHaveLength(2);
    expect(outcomes.every((outcome) => outcome.status === "stored")).toBe(true);
  });

  it("队列满时丢弃低优先级 info，保留 urgent", () => {
    const { pipeline } = makePipeline({ async review() { return okRaw; } }, { queueLimit: 2 });
    // 先用低置信度事件占位 info，再放 watch。
    const low = { ...makeEvent("low-1", "1"), confidence: 0.3 };
    const watch = makeEvent("watch-1", "1");
    const urgent = { ...makeEvent("urgent-1", "2"), priority: "urgent" as const };
    expect(pipeline.submit(low).accepted).toBe(true);
    expect(pipeline.submit(watch).accepted).toBe(true);
    expect(pipeline.submit(urgent).accepted).toBe(true);
    expect(pipeline.size).toBe(2);
    expect(pipeline.peek()?.event.eventId).toBe("urgent-1");
    // 再来一个 info 任务，队列已满（urgent+watch），应被拒绝且不能挤掉 urgent。
    expect(pipeline.submit({ ...makeEvent("info-2", "2"), priority: "info" }).accepted).toBe(false);
    expect(pipeline.peek()?.event.eventId).toBe("urgent-1");
  });

  it("设备离线暂停分析，恢复后只补最近 1 小时并丢弃过期事件", async () => {
    const reviewed: string[] = [];
    const { pipeline, audit } = makePipeline({
      async review(input) {
        reviewed.push(input.event.eventId);
        return okRaw;
      },
    });
    pipeline.pauseCamera("1");
    pipeline.submit(makeEvent("old", "1", NOW - 2 * HOUR));
    pipeline.submit(makeEvent("recent", "1", NOW - 10 * 60 * 1000));
    expect(await pipeline.drain()).toEqual([]);
    expect(pipeline.size).toBe(2);

    const resumed = pipeline.resumeCamera("1", NOW, HOUR);
    expect(resumed).toEqual({ kept: 1, dropped: 1 });
    expect(pipeline.isCameraPaused("1")).toBe(false);
    const outcomes = await pipeline.drain();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ status: "stored", eventId: "recent" });
    expect(reviewed).toEqual(["recent"]);
    expect(audit.list().some((entry) => entry.action === "ai.device.backfill" && entry.result === "ok")).toBe(true);
  });

  it("运行时：设备离线跳过分析，恢复只回补最近 1 小时，并记录审计", async () => {
    const localModel: AiModel = {
      id: "local-vlm",
      kind: "vlm",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl:3b",
      privacy: "local",
      capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
      enabled: true,
      pricePer1kCny: 0,
    };
    const machine = new AiStateMachine(() => NOW);
    const reviewed: string[] = [];
    const runtime = new AiRuntime({
      machine,
      models: () => [localModel],
      scenes: () => [makeScene("1")],
      engine: {
        async review(input) {
          reviewed.push(input.event.eventId);
          return okRaw;
        },
      },
      fetchImpl: (async () => ({ ok: true }) as Response) as unknown as typeof fetch,
      now: () => NOW,
      autoTick: false,
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");

    runtime.setDeviceOffline("1");
    expect(runtime.isDeviceOffline("1")).toBe(true);
    runtime.submit(makeEvent("rt-old", "1", NOW - 2 * HOUR));
    runtime.submit(makeEvent("rt-recent", "1", NOW - 15 * 60 * 1000));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reviewed).toEqual([]);
    expect(runtime.audit.list().some((entry) => entry.action === "ai.scene.paused")).toBe(true);

    const resumed = runtime.setDeviceOnline("1", NOW);
    expect(resumed).toEqual({ kept: 1, dropped: 1 });
    await waitFor(() => runtime.observations().length === 1);
    expect(reviewed).toEqual(["rt-recent"]);
    expect(runtime.observations()[0].eventId).toBe("rt-recent");
    expect(runtime.audit.list().some((entry) => entry.action === "ai.device.resumed")).toBe(true);
    runtime.dispose();
  });

  it("运行时：两路不同摄像头并发 2，但单摄像头并发不超过 1", async () => {
    const localModel: AiModel = {
      id: "local-vlm",
      kind: "vlm",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl:3b",
      privacy: "local",
      capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
      enabled: true,
      pricePer1kCny: 0,
    };
    let inFlight = 0;
    let maxInFlight = 0;
    const perCamera = new Map<string, number>();
    const maxPerCamera = new Map<string, number>();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const machine = new AiStateMachine(() => NOW);
    const runtime = new AiRuntime({
      machine,
      models: () => [localModel],
      scenes: () => [makeScene("1"), makeScene("2")],
      engine: {
        async review(input) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const camera = input.event.deviceId;
          const count = (perCamera.get(camera) ?? 0) + 1;
          perCamera.set(camera, count);
          maxPerCamera.set(camera, Math.max(maxPerCamera.get(camera) ?? 0, count));
          await gate;
          perCamera.set(camera, (perCamera.get(camera) ?? 1) - 1);
          inFlight -= 1;
          return okRaw;
        },
      },
      fetchImpl: (async () => ({ ok: true }) as Response) as unknown as typeof fetch,
      now: () => NOW,
      autoTick: false,
    });
    machine.enable();
    await waitFor(() => machine.phase === "ready");
    runtime.submit(makeEvent("m1a", "1"));
    runtime.submit(makeEvent("m1b", "1"));
    runtime.submit(makeEvent("m2a", "2"));
    await waitFor(() => inFlight === 2);
    expect(maxInFlight).toBe(2);
    expect(maxPerCamera.get("1")).toBe(1);
    expect(maxPerCamera.get("2")).toBe(1);
    release();
    await waitFor(() => runtime.observations().length === 3);
    expect(maxInFlight).toBe(2);
    expect(maxPerCamera.get("1")).toBe(1);
    runtime.dispose();
  });
});