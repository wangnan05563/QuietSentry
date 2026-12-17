import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProbeScheduler } from "./probeScheduler";

describe("2s 状态轮询调度（NFR-PCM-01）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("默认每 2000ms 探测一次，4 台设备并发不超过 4，第 5 台排队", async () => {
    const active = new Set<string>();
    let peak = 0;
    const calls: string[] = [];
    const scheduler = createProbeScheduler({
      probe: (id) => {
        calls.push(id);
        active.add(id);
        peak = Math.max(peak, active.size);
        return new Promise((resolve) => {
          setTimeout(() => {
            active.delete(id);
            resolve();
          }, 50);
        });
      },
    });
    for (const id of ["d1", "d2", "d3", "d4", "d5"]) scheduler.add(id);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(active.size).toBe(4);
    expect(calls).toEqual(["d1", "d2", "d3", "d4"]);
    expect(scheduler.getStats().queued).toBe(1);

    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toEqual(["d1", "d2", "d3", "d4", "d5"]);
    expect(peak).toBe(4);
    await vi.advanceTimersByTimeAsync(50);

    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.filter((id) => id === "d1").length).toBe(2);
    expect(scheduler.getStats().maxConcurrentObserved).toBe(4);
    scheduler.stop();
  });

  it("同一设备串行：上一轮未结束时不会发起第二个探测", async () => {
    let inFlight = 0;
    let overlap = false;
    const scheduler = createProbeScheduler({
      probe: () => {
        inFlight += 1;
        if (inFlight > 1) overlap = true;
        return new Promise((resolve) => {
          setTimeout(() => {
            inFlight -= 1;
            resolve();
          }, 800);
        });
      },
    });
    scheduler.add("steady");
    scheduler.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(overlap).toBe(false);
    // 固定 2s 节奏：0ms / 2000ms / 4000ms / 6000ms 各发起一次，且单设备不重叠
    expect(scheduler.getStats().started).toBe(4);
    scheduler.stop();
  });

  it("1500ms 未返回记为超时，并继续按 2s 节奏下一轮", async () => {
    const results: string[] = [];
    const scheduler = createProbeScheduler({
      probe: () => new Promise((resolve) => setTimeout(resolve, 5000)),
      onResult: (result) => results.push(`${result.deviceId}:${result.outcome}:${result.durationMs}`),
    });
    scheduler.add("hung");
    scheduler.start();
    await vi.advanceTimersByTimeAsync(1600);
    expect(results).toEqual(["hung:timeout:1500"]);
    expect(scheduler.getStats().timedOut).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(scheduler.getStats().started).toBe(2);
    scheduler.stop();
  });

  it("停止后不再发起探测，移除设备后不再排队", async () => {
    const probe = vi.fn((_deviceId: string, _signal: AbortSignal) => Promise.resolve());
    const scheduler = createProbeScheduler({ probe });
    scheduler.add("d1");
    scheduler.add("d2");
    scheduler.remove("d2");
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0]?.[0]).toBe("d1");
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
