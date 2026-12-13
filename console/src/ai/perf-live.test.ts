// @ts-nocheck —— 真实云性能冒烟使用 Node fs/process；构建产物不需要 Node 类型。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AiRuntime } from "./aiRuntime";
import { buildSceneTemplate } from "./sceneTemplates";
import { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiModel, Observation, SceneRule } from "./types";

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

const CAMERAS = [1, 2, 3, 4, 5];
const ROUNDS = 3;
const NOW = Date.now();

function scene(camera: number): SceneRule {
  const base = buildSceneTemplate("door", { cameraId: `cam-${camera}`, now: NOW });
  return {
    ...base,
    sceneId: `perf-door-${camera}`,
    enabled: true,
    privacy: { ...base.privacy, modelPolicy: "cloud_allowed", faceBlur: true },
    gate: { ...base.gate, maxFrames: 1, minConfidence: 0.2 },
  };
}

function event(camera: number, round: number): AiEvent {
  return {
    eventId: `perf-${round}-${camera}`,
    deviceId: `cam-${camera}`,
    type: "human",
    occurredAt: NOW + round * 1000,
    confidence: 0.9,
    label: `摄像头 ${camera} 门口事件`,
    snapshotDataUrl: imageUrl,
  };
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("等待观察超时");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("T08567 真实云 VLM 五路事件性能冒烟", () => {
  it.skipIf(!apiKey)("5 台摄像头 × 3 轮事件全部入库，记录 P50/P95 延迟与 RSS", async () => {
    const scenes = CAMERAS.map(scene);
    const machine = new AiStateMachine();
    const observations: Observation[] = [];
    const submittedAt = new Map<string, number>();
    const observedAt = new Map<string, number>();
    const rssBefore = process.memoryUsage().rss;
    const cpuBefore = process.cpuUsage();
    const wallStart = Date.now();

    const runtime = new AiRuntime({
      machine,
      models: () => [model],
      scenes: () => scenes,
      apiKey: async () => apiKey,
      autoApproveCloud: true,
      autoTick: false,
      onObservation: (observation) => {
        observations.push(observation);
        observedAt.set(observation.eventId, Date.now());
      },
    });

    try {
      expect(machine.enable()).toBe(true);
      expect(machine.healthOk()).toBe(true);

      for (let round = 1; round <= ROUNDS; round += 1) {
        const expected = round * CAMERAS.length;
        for (const camera of CAMERAS) {
          const item = event(camera, round);
          submittedAt.set(item.eventId, Date.now());
          const result = runtime.submit(item);
          expect(result.accepted, `${item.eventId}: ${result.reason}`).toBe(true);
        }
        try {
          await waitFor(() => observations.length >= expected, 90_000);
        } catch (error) {
          console.log(
            "T08567_AUDIT=" +
              JSON.stringify({
                round,
                machine: machine.state,
                queueSize: runtime.queueSize(),
                audit: runtime.audit.list().slice(-12),
              }),
          );
          throw error;
        }
      }

      const latencies = observations.map((observation) =>
        (observedAt.get(observation.eventId) ?? 0) - (submittedAt.get(observation.eventId) ?? 0),
      );
      const wallMs = Date.now() - wallStart;
      const cpu = process.cpuUsage(cpuBefore);
      const result = {
        modelId: model.id,
        cameras: CAMERAS.length,
        rounds: ROUNDS,
        stored: observations.length,
        queueSize: runtime.queueSize(),
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        maxMs: Math.max(...latencies),
        minMs: Math.min(...latencies),
        rssBefore,
        rssAfter: process.memoryUsage().rss,
        wallMs,
        cpuUserMs: Math.round(cpu.user / 1000),
        cpuSystemMs: Math.round(cpu.system / 1000),
        cpuPercent: Number((((cpu.user + cpu.system) / 1000 / wallMs) * 100).toFixed(1)),
        latencySamples: latencies,
        // 云 P95 预算 12s（PRD §11）。单次冒烟会受云侧波动影响，只记录不硬断言，
        // 避免把性能观测变成不稳定的 CI 门槛；是否达标由验收报告判定。
        p95BudgetMs: 12_000,
        p95BudgetOk: percentile(latencies, 95) <= 12_000,
        severities: observations.reduce<Record<string, number>>((acc, observation) => {
          acc[observation.severity] = (acc[observation.severity] ?? 0) + 1;
          return acc;
        }, {}),
      };
      console.log("T08567_PERF_RESULT=" + JSON.stringify(result));

      expect(observations.length).toBe(CAMERAS.length * ROUNDS);
      expect(result.queueSize).toBe(0);
      expect(result.p95Ms).toBeGreaterThan(0);
      expect(observations.every((observation) => observation.modelId === model.id)).toBe(true);
      expect(observations.every((observation) => observation.state === "stored")).toBe(true);
    } finally {
      runtime.dispose();
    }
  }, 180_000);

  it.skipIf(!apiKey)("单 Console 2 路 VLM 并发：2 台摄像头 × 3 轮全部入库", async () => {
    const cameras = [1, 2];
    const scenes = cameras.map(scene);
    const machine = new AiStateMachine();
    const observations: Observation[] = [];
    const submittedAt = new Map<string, number>();
    const observedAt = new Map<string, number>();
    const rssBefore = process.memoryUsage().rss;
    const cpuBefore = process.cpuUsage();
    const wallStart = Date.now();

    const runtime = new AiRuntime({
      machine,
      models: () => [model],
      scenes: () => scenes,
      apiKey: async () => apiKey,
      autoApproveCloud: true,
      maxConcurrency: 2,
      autoTick: false,
      onObservation: (observation) => {
        observations.push(observation);
        observedAt.set(observation.eventId, Date.now());
      },
    });

    try {
      expect(machine.enable()).toBe(true);
      expect(machine.healthOk()).toBe(true);

      for (let round = 1; round <= ROUNDS; round += 1) {
        const expected = round * cameras.length;
        for (const camera of cameras) {
          const item = { ...event(camera, round), eventId: `conc-${round}-${camera}` };
          submittedAt.set(item.eventId, Date.now());
          expect(runtime.submit(item).accepted).toBe(true);
        }
        await waitFor(() => observations.length >= expected, 90_000);
      }

      const latencies = observations.map((observation) =>
        (observedAt.get(observation.eventId) ?? 0) - (submittedAt.get(observation.eventId) ?? 0),
      );
      const wallMs = Date.now() - wallStart;
      const cpu = process.cpuUsage(cpuBefore);
      const result = {
        modelId: model.id,
        concurrency: 2,
        cameras: cameras.length,
        rounds: ROUNDS,
        stored: observations.length,
        queueSize: runtime.queueSize(),
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        maxMs: Math.max(...latencies),
        wallMs,
        cpuUserMs: Math.round(cpu.user / 1000),
        cpuSystemMs: Math.round(cpu.system / 1000),
        cpuPercent: Number((((cpu.user + cpu.system) / 1000 / wallMs) * 100).toFixed(1)),
        rssBefore,
        rssAfter: process.memoryUsage().rss,
        latencySamples: latencies,
        p95BudgetMs: 12_000,
        p95BudgetOk: percentile(latencies, 95) <= 12_000,
      };
      console.log("T08567_CONCURRENCY_RESULT=" + JSON.stringify(result));

      expect(observations.length).toBe(cameras.length * ROUNDS);
      expect(result.queueSize).toBe(0);
      expect(observations.every((observation) => observation.state === "stored")).toBe(true);
    } finally {
      runtime.dispose();
    }
  }, 180_000);
});
