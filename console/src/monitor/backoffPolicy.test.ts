import { describe, expect, it } from "vitest";
import { createReconnectBackoff } from "./backoffPolicy";

describe("重连退让机制（NFR-PCM-13）", () => {
  it("连续 5 次探测中 ≥2 次设备端排队超时 → 3000ms 且标已降频", () => {
    const backoff = createReconnectBackoff();
    backoff.recordProbe({ ts: 0, timedOut: false, deviceQueued: false });
    backoff.recordProbe({ ts: 2000, timedOut: true, deviceQueued: true });
    expect(backoff.getState().degraded).toBe(false);
    const state = backoff.recordProbe({ ts: 4000, timedOut: true, deviceQueued: true });
    expect(state.intervalMs).toBe(3000);
    expect(state.degraded).toBe(true);
    expect(state.label).toBe("已降频");
    expect(state.reason).toContain("设备端排队");
  });

  it("网络侧超时（非设备排队）不触发降频", () => {
    const backoff = createReconnectBackoff();
    for (let i = 0; i < 8; i += 1) {
      backoff.recordProbe({ ts: i * 2000, timedOut: true, deviceQueued: false });
    }
    const state = backoff.getState();
    expect(state.degraded).toBe(false);
    expect(state.intervalMs).toBe(2000);
    expect(state.label).toBe("正常");
  });

  it("窗口滑动后旧超时不再计入（5 次窗口）", () => {
    const backoff = createReconnectBackoff();
    backoff.recordProbe({ ts: 0, timedOut: true, deviceQueued: true });
    backoff.recordProbe({ ts: 2000, timedOut: true, deviceQueued: true });
    backoff.recordProbe({ ts: 4000, timedOut: false, deviceQueued: false });
    const state = backoff.getState();
    // 降频后连续成功不足以恢复（<10）
    expect(state.degraded).toBe(true);
    expect(state.consecutiveSuccess).toBe(1);
  });

  it("连续 10 次成功恢复 2000ms，中途失败重新计数", () => {
    const backoff = createReconnectBackoff();
    backoff.recordProbe({ ts: 0, timedOut: true, deviceQueued: true });
    backoff.recordProbe({ ts: 100, timedOut: true, deviceQueued: true });
    expect(backoff.getState().degraded).toBe(true);
    for (let i = 0; i < 9; i += 1) backoff.recordProbe({ ts: 200 + i * 3000, timedOut: false, deviceQueued: false });
    expect(backoff.getState().intervalMs).toBe(3000);
    backoff.recordProbe({ ts: 9000, timedOut: true, deviceQueued: false });
    expect(backoff.getState().consecutiveSuccess).toBe(0);
    for (let i = 0; i < 10; i += 1) backoff.recordProbe({ ts: 10000 + i * 3000, timedOut: false, deviceQueued: false });
    const state = backoff.getState();
    expect(state.degraded).toBe(false);
    expect(state.intervalMs).toBe(2000);
    expect(state.label).toBe("正常");
  });

  it("退让绝不产生离线判定", () => {
    const backoff = createReconnectBackoff();
    for (let i = 0; i < 20; i += 1) {
      backoff.recordProbe({ ts: i * 2000, timedOut: true, deviceQueued: true });
    }
    expect(backoff.getState().degraded).toBe(true);
    expect(backoff.impliesOffline()).toBe(false);
  });
});