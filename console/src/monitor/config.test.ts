import { describe, expect, it } from "vitest";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  DEGRADE_INTERVAL_MS,
  DEFAULT_PROBE_POLICY,
  LOW_FREQ_RECONNECT_MS,
  MAX_CONCURRENT_PROBES,
  MAX_MANAGED_DEVICES,
  OFFLINE_MISS,
  OFFLINE_MS,
  POLL_MS,
  PROBE_TIMEOUT_MS,
  RECONNECT_MAX_ATTEMPTS,
  backoffDelayMs,
  describeMonitorConfig,
  effectiveProbeInterval,
  reconnectIntervalMs,
} from "./config";

describe("统一探测与退让配置", () => {
  it("与 PRD §11.4 常量一致", () => {
    expect(POLL_MS).toBe(2000);
    expect(PROBE_TIMEOUT_MS).toBe(1500);
    expect(MAX_CONCURRENT_PROBES).toBe(4);
    expect(MAX_MANAGED_DEVICES).toBe(5);
    expect(OFFLINE_MS).toBe(15000);
    expect(OFFLINE_MISS).toBe(5);
    expect(RECONNECT_MAX_ATTEMPTS).toBe(10);
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_MAX_MS).toBe(8000);
    expect(DEGRADE_INTERVAL_MS).toBe(3000);
    expect(DEFAULT_PROBE_POLICY.pollMs).toBe(POLL_MS);
  });

  it("退避按 500ms×2^n 增长并封顶 8s", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((attempt) => backoffDelayMs(attempt))).toEqual([
      500, 1000, 2000, 4000, 8000, 8000, 8000,
    ]);
    expect(backoffDelayMs(-3)).toBe(500);
    expect(backoffDelayMs(Number.NaN)).toBe(500);
  });

  it("重连 10 次后转 30s 低频而不是放弃", () => {
    expect(reconnectIntervalMs(9)).toBe(8000);
    expect(reconnectIntervalMs(10)).toBe(LOW_FREQ_RECONNECT_MS);
    expect(reconnectIntervalMs(25)).toBe(30000);
  });

  it("资源告急降频只把间隔从 2s 拉到 3s", () => {
    expect(effectiveProbeInterval(false)).toBe(2000);
    expect(effectiveProbeInterval(true)).toBe(3000);
  });

  it("配置快照字段完整且可序列化", () => {
    const snapshot = describeMonitorConfig();
    expect(snapshot.recoverSuccessStreak).toBe(10);
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    expect(Object.isFrozen(snapshot)).toBe(false);
  });
});