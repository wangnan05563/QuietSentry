import { describe, expect, it } from "vitest";
import { PREVIEW_BUDGET, createPreviewPipeline, evaluatePreviewBudget } from "./cameraPreviewPipeline";

describe("本地摄像头实时预览推帧（NFR-PCM-09）", () => {
  it("按 15fps 节流：30fps 输入只输出 15fps，忙时丢弃旧帧保留最新", () => {
    let clock = 0;
    const frames: number[] = [];
    const pipeline = createPreviewPipeline({ onFrame: (f) => frames.push(f.capturedAt), now: () => clock });
    pipeline.start();
    // 2 秒内每 1000/30ms 推一帧
    for (let i = 0; i < 60; i += 1) {
      clock = Math.round((i * 1000) / 30);
      pipeline.pushFrame({ width: 640, height: 480, bytes: 30000, capturedAt: clock });
    }
    const stats = pipeline.getStats();
    expect(stats.emittedFrames).toBeGreaterThanOrEqual(29);
    expect(stats.emittedFrames).toBeLessThanOrEqual(31);
    expect(stats.droppedFrames).toBeGreaterThan(0);
    expect(stats.firstFrameLatencyMs).toBe(0);
    expect(stats.transport).toBe("direct-rust");
    expect(stats.viaHttpLoopback).toBe(false);
    // 补发 latest-wins：忙时丢弃旧待发帧，只补发最新一帧
    const latest: number[] = [];
    const second = createPreviewPipeline({ onFrame: (f) => latest.push(f.capturedAt), now: () => clock });
    clock = 0;
    second.start();
    expect(second.pushFrame({ width: 640, height: 480, bytes: 1, capturedAt: 0 })).toBe(true);
    clock = 10;
    expect(second.pushFrame({ width: 640, height: 480, bytes: 1, capturedAt: 10 })).toBe(false);
    clock = 20;
    expect(second.pushFrame({ width: 640, height: 480, bytes: 1, capturedAt: 20 })).toBe(false);
    clock = 100;
    expect(second.flushPending()).toBe(true);
    expect(latest).toEqual([0, 20]);
    expect(second.getStats().droppedFrames).toBe(1);
    expect(second.flushPending()).toBe(false);
  });

  it("未启动时推帧被忽略；start 重置统计", () => {
    let clock = 0;
    const pipeline = createPreviewPipeline({ onFrame: () => {}, now: () => clock });
    expect(pipeline.pushFrame({ width: 640, height: 480, bytes: 1, capturedAt: 0 })).toBe(false);
    pipeline.start();
    clock = 500;
    expect(pipeline.pushFrame({ width: 640, height: 480, bytes: 1, capturedAt: 500 })).toBe(true);
    expect(pipeline.getStats().firstFrameLatencyMs).toBe(500);
    pipeline.start();
    expect(pipeline.getStats()).toMatchObject({ emittedFrames: 0, firstFrameLatencyMs: null });
  });

  it("默认常量符合预算（首帧 1.5s / 15fps / 640x480 / CPU 8% / 内存 30MB）", () => {
    expect(PREVIEW_BUDGET).toMatchObject({ firstFrameMs: 1500, minFps: 15, cpuDeltaPercent: 8, memDeltaMb: 30, resolution: "640x480" });
  });

  it("预算判定：达标通过，超限列出全部失败项", () => {
    const base = {
      startedAt: 0,
      firstFrameAt: 800,
      firstFrameLatencyMs: 800,
      emittedFrames: 450,
      droppedFrames: 0,
      measuredFps: 15.2,
      cpuDeltaPercent: 5,
      memDeltaMb: 18,
      transport: "direct-rust" as const,
      viaHttpLoopback: false as const,
    };
    expect(evaluatePreviewBudget(base)).toEqual({ ok: true, failures: [] });
    const bad = evaluatePreviewBudget({ ...base, firstFrameLatencyMs: 1800, measuredFps: 11, cpuDeltaPercent: 12, memDeltaMb: 45 });
    expect(bad.ok).toBe(false);
    expect(bad.failures).toHaveLength(4);
    expect(evaluatePreviewBudget({ ...base, viaHttpLoopback: true as unknown as false }).failures[0]).toContain("HTTP 回环");
  });
});
