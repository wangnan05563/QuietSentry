import { POLL_MS, SAMPLE_RING_SIZE } from "./config";

export interface LinkSample {
  ts: number;
  ok: boolean;
  rttMs: number | null;
  bitrateKbps?: number | null;
  heartbeatAt?: number | null;
}

export interface LinkMetricsSummary {
  window: number;
  sampleCount: number;
  successRate: number;
  rttP50: number | null;
  rttP95: number | null;
  jitterMs: number | null;
  currentBitrateKbps: number | null;
  avgBitrateKbps: number | null;
  heartbeatAgeMs: number | null;
  lastProbeAgeMs: number | null;
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function summarizeLinkSamples(samples: LinkSample[], now: number): LinkMetricsSummary {
  const count = samples.length;
  const okCount = samples.filter((sample) => sample.ok).length;
  const rtts = samples
    .map((sample) => sample.rttMs)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const bitrates = samples
    .map((sample) => sample.bitrateKbps)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  let jitter: number | null = null;
  if (rtts.length >= 2) {
    let total = 0;
    for (let i = 1; i < rtts.length; i += 1) total += Math.abs(rtts[i] - rtts[i - 1]);
    jitter = Math.round((total / (rtts.length - 1)) * 10) / 10;
  }
  const latestHeartbeat = [...samples].reverse().find((sample) => typeof sample.heartbeatAt === "number");
  const lastSample = samples[count - 1];
  return {
    window: count,
    sampleCount: count,
    successRate: count === 0 ? 0 : Math.round((okCount / count) * 1000) / 1000,
    rttP50: percentile(rtts, 50),
    rttP95: percentile(rtts, 95),
    jitterMs: jitter,
    currentBitrateKbps: bitrates.length > 0 ? bitrates[bitrates.length - 1] : null,
    avgBitrateKbps: bitrates.length > 0 ? Math.round(bitrates.reduce((a, b) => a + b, 0) / bitrates.length) : null,
    heartbeatAgeMs: latestHeartbeat ? Math.max(0, now - latestHeartbeat.heartbeatAt!) : null,
    lastProbeAgeMs: lastSample ? Math.max(0, now - lastSample.ts) : null,
  };
}

/**
 * 实时链路指标（PRD §7 PCM-FR-04 / NFR-PCM-01/04）：
 * 样本环容量 1800（2s 节奏 ≈ 1 小时），滚动计算成功率、RTT P50/P95、抖动、
 * 码率与心跳年龄；全程本地内存，不落盘、不外发。
 */
export function createLinkMetricsTracker(capacity = SAMPLE_RING_SIZE) {
  const ring: LinkSample[] = [];
  const stats = { recorded: 0, dropped: 0 };

  function windowSamples(size: number): LinkSample[] {
    if (size >= ring.length) return [...ring];
    return ring.slice(ring.length - size);
  }

  return {
    record(sample: LinkSample): void {
      ring.push({ ...sample });
      stats.recorded += 1;
      while (ring.length > capacity) {
        ring.shift();
        stats.dropped += 1;
      }
    },
    /** 最近 windowMs 毫秒内的指标（默认取最近 60 个采样点）。 */
    summarize(now: number, windowMs = POLL_MS * 30): LinkMetricsSummary {
      const samples = windowSamples(60).filter((sample) => now - sample.ts <= windowMs);
      return summarizeLinkSamples(samples, now);
    },
    summarizeAll(now: number): LinkMetricsSummary {
      return summarizeLinkSamples([...ring], now);
    },
    size(): number {
      return ring.length;
    },
    getStats(): { recorded: number; dropped: number; capacity: number } {
      return { ...stats, capacity };
    },
    clear(): void {
      ring.length = 0;
    },
  };
}