// @ts-nocheck —— 长稳压测使用 Node fs/process；默认跳过，只有显式设置 SOAK_MINUTES 才运行。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AiRuntime } from "./aiRuntime";
import { buildSceneTemplate } from "./sceneTemplates";
import { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiModel, Observation, SceneRule } from "./types";

const imagePath = fileURLToPath(new URL("../../../docs/evidence/t08603/device-camera-frame-2026-12-08.jpg", import.meta.url));
const imageUrl = `data:image/jpeg;base64,${readFileSync(imagePath).toString("base64")}`;
const apiKey = process.env.AGNES_API_KEY ?? "";
const soakMinutes = Number(process.env.SOAK_MINUTES ?? 0);
const intervalMs = Number(process.env.SOAK_INTERVAL_MS ?? 120_000);
const csvPath = process.env.SOAK_CSV ?? fileURLToPath(new URL("../../../docs/evidence/t08567/soak-24h.csv", import.meta.url));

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
const NOW = Date.now();

function scene(camera: number): SceneRule {
  const base = buildSceneTemplate("door", { cameraId: `soak-${camera}`, now: NOW });
  return {
    ...base,
    sceneId: `soak-door-${camera}`,
    enabled: true,
    privacy: { ...base.privacy, modelPolicy: "cloud_allowed", faceBlur: true },
    gate: { ...base.gate, maxFrames: 1, minConfidence: 0.2 },
  };
}

function event(camera: number, round: number): AiEvent {
  return {
    eventId: `soak-${round}-${camera}`,
    deviceId: `soak-${camera}`,
    type: "human",
    occurredAt: NOW + round * intervalMs,
    confidence: 0.9,
    label: `长稳摄像头 ${camera} 门口事件`,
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
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("T08567 24h 长稳", () => {
  it.skipIf(!apiKey || soakMinutes <= 0)(
    `5 路摄像头连续 ${soakMinutes} 分钟：事件不丢失、队列可见、RSS 采样`,
    async () => {
      mkdirSync(dirname(csvPath), { recursive: true });
      if (!existsSync(csvPath)) {
        writeFileSync(csvPath, "elapsedMin,round,submitted,stored,failed,queue,rssMb,cpuPercent,p50Ms,p95Ms\n");
      }

      const scenes = CAMERAS.map(scene);
      const machine = new AiStateMachine();
      const observations: Observation[] = [];
      const submittedAt = new Map<string, number>();
      const observedAt = new Map<string, number>();
      const started = Date.now();
      let submitted = 0;
      let rejected = 0;
      const latencies: number[] = [];
      let rssMin = Infinity;
      let rssMax = 0;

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
          latencies.push((observedAt.get(observation.eventId) ?? 0) - (submittedAt.get(observation.eventId) ?? 0));
        },
      });

      const cpuBefore = process.cpuUsage();
      const rounds = Math.ceil((soakMinutes * 60_000) / intervalMs);

      try {
        expect(machine.enable()).toBe(true);
        expect(machine.healthOk()).toBe(true);

        for (let round = 1; round <= rounds; round += 1) {
          for (const camera of CAMERAS) {
            const item = event(camera, round);
            submittedAt.set(item.eventId, Date.now());
            const result = runtime.submit(item);
            if (result.accepted) submitted += 1;
            else rejected += 1;
          }
          const expected = submitted;
          try {
            await waitFor(() => observations.length >= expected, Math.max(90_000, intervalMs * 2));
          } catch {
            console.log("T08567_SOAK_AUDIT=" + JSON.stringify({ round, queue: runtime.queueSize(), audit: runtime.audit.list().slice(-8) }));
          }

          const rssMb = process.memoryUsage().rss / 1024 / 1024;
          rssMin = Math.min(rssMin, rssMb);
          rssMax = Math.max(rssMax, rssMb);
          const cpu = process.cpuUsage(cpuBefore);
          const elapsedMin = (Date.now() - started) / 60_000;
          const cpuPercent = Number((((cpu.user + cpu.system) / 1000 / (Date.now() - started)) * 100).toFixed(1));
          const roundLatencies = latencies.slice(-CAMERAS.length);
          const failedNow = round * CAMERAS.length - observations.length;
          appendFileSync(
            csvPath,
            [
              elapsedMin.toFixed(1),
              round,
              submitted,
              observations.length,
              failedNow,
              runtime.queueSize(),
              rssMb.toFixed(1),
              cpuPercent,
              percentile(roundLatencies, 50),
              percentile(roundLatencies, 95),
            ].join(",") + "\n",
          );
          console.log(
            `T08567_SOAK_TICK=${JSON.stringify({ elapsedMin: Number(elapsedMin.toFixed(1)), round, stored: observations.length, failed: failedNow, rejected, queue: runtime.queueSize(), rssMb: Number(rssMb.toFixed(1)), cpuPercent })}`,
          );

          if (round < rounds) {
            const waitMs = started + round * intervalMs - Date.now();
            if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
          }
        }

        const failed = rounds * CAMERAS.length - observations.length;
        const result = {
          minutes: soakMinutes,
          rounds,
          attempted: rounds * CAMERAS.length,
          submitted,
          rejected,
          stored: observations.length,
          failed,
          failureRate: Number((failed / (rounds * CAMERAS.length)).toFixed(4)),
          queueSize: runtime.queueSize(),
          rssMinMb: Number(rssMin.toFixed(1)),
          rssMaxMb: Number(rssMax.toFixed(1)),
          rssGrowthMb: Number((rssMax - rssMin).toFixed(1)),
          p50Ms: percentile(latencies, 50),
          p95Ms: percentile(latencies, 95),
          maxMs: Math.max(...latencies),
          csvPath,
        };
        console.log("T08567_SOAK_RESULT=" + JSON.stringify(result));
        expect(result.failureRate).toBeLessThanOrEqual(0.01);
        expect(result.queueSize).toBe(0);
      } finally {
        runtime.dispose();
      }
    },
    (soakMinutes + 10) * 60_000,
  );
});
