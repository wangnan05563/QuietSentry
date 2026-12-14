// @ts-nocheck —— 长稳压测使用 Node fs/process；默认跳过，只有显式设置 SOAK_MINUTES 才运行。
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const stallTimeoutMs = Number(process.env.SOAK_STALL_MS ?? Math.max(90_000, intervalMs * 2));
// 允许指向本地 mock/网关做离线演练；默认仍是线上 agnes。
const soakBaseUrl = process.env.SOAK_BASE_URL ?? "https://apihub.agnes-ai.com/v1";
// 模型"恒返回空标签"时入库率仍是 100%，只看失败率会被骗过；这里给一个可配置的质量上限。
const maxEmptyLabelRate = Number(process.env.SOAK_MAX_EMPTY_LABEL_RATE ?? 0.2);

const CSV_HEADER =
  "elapsedMin,round,submitted,rejected,stored,failed,uncertain,emptyLabels,alerts,cancelled,queue,rssMb,cpuPercent,p50Ms,p95Ms\n";

const model: AiModel = {
  id: "cloud-agnes",
  kind: "vlm",
  baseUrl: soakBaseUrl,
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
    `5 路摄像头连续 ${soakMinutes} 分钟：事件不丢失、队列可见、空标签可观测、RSS 采样`,
    async () => {
      mkdirSync(dirname(csvPath), { recursive: true });
      // 每次运行都重写表头：计数器（submitted/stored）在进程内从 0 开始，往上次的文件续写
      // 会让分析脚本读到两段互不相接的累计值，甚至把上一轮的失败/队列峰值算进本轮判定。
      // 需要保留历史轮次时由调用方换文件名（如 -attempt2.csv），不要续写同一个文件。
      writeFileSync(csvPath, CSV_HEADER);

      const scenes = CAMERAS.map(scene);
      const machine = new AiStateMachine();
      const observations: Observation[] = [];
      const submittedAt = new Map<string, number>();
      const latencies: number[] = [];
      let submitted = 0;
      let rejected = 0;
      let alerts = 0;
      let stalls = 0;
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
          latencies.push(Date.now() - (submittedAt.get(observation.eventId) ?? Date.now()));
        },
        onAlert: () => {
          alerts += 1;
        },
      });

      const cpuBefore = process.cpuUsage();
      const started = Date.now();
      const deadline = started + soakMinutes * 60_000;
      const resolvedCount = () => {
        const counters = runtime.countersSnapshot();
        return counters.stored + counters.cancelled + counters.contentSkipped + counters.healthFailed;
      };
      let round = 0;

      try {
        expect(machine.enable()).toBe(true);
        expect(machine.healthOk()).toBe(true);

        // 按截止时间循环，而不是预先算固定轮数：慢轮次不再被伪造成"失败轮"。
        while (Date.now() < deadline) {
          round += 1;
          for (const camera of CAMERAS) {
            const item = event(camera, round);
            submittedAt.set(item.eventId, Date.now());
            const result = runtime.submit(item);
            if (result.accepted) submitted += 1;
            else rejected += 1;
          }

          try {
            await waitFor(() => resolvedCount() >= submitted, stallTimeoutMs);
          } catch {
            // 卡住时不要一直等到外层 timeout：主动中断在途调用，让后续轮次至少能跑。
            stalls += 1;
            runtime.cancelInFlight();
            console.log(
              "T08567_SOAK_STALL=" +
                JSON.stringify({ round, queue: runtime.queueSize(), audit: runtime.audit.list().slice(-8) }),
            );
            await new Promise((resolve) => setTimeout(resolve, 5_000));
          }

          const counters = runtime.countersSnapshot();
          const rssMb = process.memoryUsage().rss / 1024 / 1024;
          rssMin = Math.min(rssMin, rssMb);
          rssMax = Math.max(rssMax, rssMb);
          const cpu = process.cpuUsage(cpuBefore);
          const elapsedMin = (Date.now() - started) / 60_000;
          const cpuPercent = Number((((cpu.user + cpu.system) / 1000 / (Date.now() - started)) * 100).toFixed(1));
          const roundLatencies = latencies.slice(-CAMERAS.length);
          const uncertain = observations.filter((item) => item.uncertain).length;
          const emptyLabels = observations.filter((item) => item.flags?.includes("empty_labels")).length;
          const lost = submitted - counters.stored;

          appendFileSync(
            csvPath,
            [
              elapsedMin.toFixed(1),
              round,
              submitted,
              rejected,
              counters.stored,
              lost,
              uncertain,
              emptyLabels,
              alerts,
              counters.cancelled,
              runtime.queueSize(),
              rssMb.toFixed(1),
              cpuPercent,
              percentile(roundLatencies, 50),
              percentile(roundLatencies, 95),
            ].join(",") + "\n",
          );
          console.log(
            `T08567_SOAK_TICK=${JSON.stringify({
              elapsedMin: Number(elapsedMin.toFixed(1)),
              round,
              stored: counters.stored,
              lost,
              rejected,
              uncertain,
              emptyLabels,
              cancelled: counters.cancelled,
              queue: runtime.queueSize(),
              rssMb: Number(rssMb.toFixed(1)),
              cpuPercent,
            })}`,
          );

          const waitMs = started + round * intervalMs - Date.now();
          if (waitMs > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, waitMs));
        }

        // 截止后给最后一批事件一个收尾窗口；仍不齐就如实计失败。
        if (resolvedCount() < submitted) {
          try {
            await waitFor(() => resolvedCount() >= submitted, Math.max(180_000, stallTimeoutMs));
          } catch {
            stalls += 1;
            runtime.cancelInFlight();
          }
        }

        const counters = runtime.countersSnapshot();
        const attempted = submitted + rejected;
        const lost = submitted - counters.stored;
        const emptyLabels = observations.filter((item) => item.flags?.includes("empty_labels")).length;
        const uncertain = observations.filter((item) => item.uncertain).length;
        const emptyLabelRate = observations.length ? emptyLabels / observations.length : 0;
        const elapsedMin = (Date.now() - started) / 60_000;

        // 截止后补一行终态：分析脚本只看最后一行的累计值与耗时，
        // 否则最后一轮之后的收尾窗口不在 CSV 里，短时长演练会被判"未跑满"。
        const finalRss = process.memoryUsage().rss / 1024 / 1024;
        const finalCpu = process.cpuUsage(cpuBefore);
        appendFileSync(
          csvPath,
          [
            elapsedMin.toFixed(1),
            round,
            submitted,
            rejected,
            counters.stored,
            lost,
            uncertain,
            emptyLabels,
            alerts,
            counters.cancelled,
            runtime.queueSize(),
            finalRss.toFixed(1),
            Number((((finalCpu.user + finalCpu.system) / 1000 / (Date.now() - started)) * 100).toFixed(1)),
            percentile(latencies, 50),
            percentile(latencies, 95),
          ].join(",") + "\n",
        );

        const result = {
          minutes: soakMinutes,
          elapsedMin: Number(elapsedMin.toFixed(1)),
          rounds: round,
          attempted,
          submitted,
          rejected,
          stored: counters.stored,
          lost,
          cancelled: counters.cancelled,
          contentSkipped: counters.contentSkipped,
          healthFailed: counters.healthFailed,
          failureRate: Number((lost / attempted).toFixed(4)),
          uncertain,
          emptyLabels,
          emptyLabelRate: Number(emptyLabelRate.toFixed(4)),
          alerts,
          stalls,
          queueSize: runtime.queueSize(),
          rssMinMb: Number(rssMin.toFixed(1)),
          rssMaxMb: Number(rssMax.toFixed(1)),
          rssGrowthMb: Number((rssMax - rssMin).toFixed(1)),
          p50Ms: percentile(latencies, 50),
          p95Ms: percentile(latencies, 95),
          maxMs: Math.max(0, ...latencies),
          csvPath,
        };
        console.log("T08567_SOAK_RESULT=" + JSON.stringify(result));
        expect(elapsedMin).toBeGreaterThanOrEqual(soakMinutes * 0.98);
        expect(result.failureRate).toBeLessThanOrEqual(0.01);
        expect(result.queueSize).toBe(0);
        // 空标签不是硬失效（低光/遮挡可能合法出现），但必须有上限，否则"全空标签"会被判通过。
        expect(result.emptyLabelRate).toBeLessThanOrEqual(maxEmptyLabelRate);
      } finally {
        runtime.dispose();
      }
    },
    (soakMinutes + 10) * 60_000,
  );
});
