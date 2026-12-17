import { describe, expect, it } from "vitest";
import { createLinkMetricsTracker, percentile, summarizeLinkSamples } from "./linkMetrics";

describe("实时链路指标（NFR-PCM-01/04）", () => {
  it("计算成功率、RTT P50/P95 与抖动", () => {
    const summary = summarizeLinkSamples(
      [
        { ts: 1000, ok: true, rttMs: 20 },
        { ts: 3000, ok: true, rttMs: 60 },
        { ts: 5000, ok: true, rttMs: 40 },
        { ts: 7000, ok: true, rttMs: 100 },
        { ts: 9000, ok: false, rttMs: null },
      ],
      12000,
    );
    expect(summary.successRate).toBe(0.8);
    expect(summary.rttP50).toBe(40);
    expect(summary.rttP95).toBe(100);
    // |60-20|+|40-60|+|100-40| = 120 / 3 = 40
    expect(summary.jitterMs).toBe(40);
    expect(summary.lastProbeAgeMs).toBe(3000);
  });

  it("忽略 null 的 RTT 与码率，空样本安全返回", () => {
    expect(summarizeLinkSamples([], 1000)).toMatchObject({
      sampleCount: 0,
      successRate: 0,
      rttP50: null,
      rttP95: null,
      jitterMs: null,
      heartbeatAgeMs: null,
    });
    const summary = summarizeLinkSamples(
      [
        { ts: 1000, ok: true, rttMs: null, bitrateKbps: 120, heartbeatAt: 900 },
        { ts: 3000, ok: true, rttMs: 30, bitrateKbps: 180, heartbeatAt: 2900 },
      ],
      3500,
    );
    expect(summary.rttP50).toBe(30);
    expect(summary.jitterMs).toBeNull();
    expect(summary.currentBitrateKbps).toBe(180);
    expect(summary.avgBitrateKbps).toBe(150);
    expect(summary.heartbeatAgeMs).toBe(600);
  });

  it("样本环容量默认 1800，超出后丢弃最旧样本", () => {
    const tracker = createLinkMetricsTracker();
    for (let i = 0; i < 1805; i += 1) {
      tracker.record({ ts: i * 2000, ok: true, rttMs: 10 });
    }
    expect(tracker.size()).toBe(1800);
    expect(tracker.getStats()).toEqual({ recorded: 1805, dropped: 5, capacity: 1800 });
    expect(tracker.summarizeAll(1804 * 2000).sampleCount).toBe(1800);
  });

  it("summary 只统计最近窗口（60 个点 / 60s）", () => {
    const tracker = createLinkMetricsTracker();
    for (let i = 0; i < 100; i += 1) tracker.record({ ts: i * 2000, ok: i > 10, rttMs: 20 });
    const recent = tracker.summarize(99 * 2000);
    expect(recent.sampleCount).toBe(31);
    expect(recent.successRate).toBe(1);
    const older = tracker.summarizeAll(99 * 2000);
    expect(older.sampleCount).toBe(100);
    expect(older.successRate).toBeLessThan(1);
  });

  it("percentile 边界", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });
});
