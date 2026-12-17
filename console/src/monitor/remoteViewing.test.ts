import { describe, expect, it } from "vitest";
import {
  FIRST_FRAME_P95_BUDGET_MS,
  MAIN_STREAM_DURATION_MS,
  MAIN_STREAM_FPS,
  broadcastFrame,
  evaluateRemoteViewing,
  percentile,
  type EncodedFrame,
} from "./remoteViewing";

function buildMainStream(durationMs = MAIN_STREAM_DURATION_MS): number[] {
  const count = Math.round((durationMs / 1000) * MAIN_STREAM_FPS) + 1;
  return Array.from({ length: count }, (_, index) => index * (1000 / MAIN_STREAM_FPS));
}

function buildViewerSeqs(frameCount: number, viewers = 5): number[][] {
  return Array.from({ length: viewers }, () => Array.from({ length: frameCount }, (_, seq) => seq));
}

describe("remoteViewing 远程观看流媒体验证口径（NFR-PCM-10）", () => {
  it("首帧 P95 ≤ 2.0 s、主码流 10 分钟无断流、5 路并发 CPU ≤ 25%、复用同一编码帧 → 通过", () => {
    const timestamps = buildMainStream();
    const verdict = evaluateRemoteViewing({
      firstFrameLatenciesMs: [820, 950, 1100, 1200, 1350, 1500, 1620, 1700, 1800, 1950],
      frameTimestampsMs: timestamps,
      senderCpuPercent: 18,
      viewerSeqs: buildViewerSeqs(timestamps.length, 5),
    });
    expect(verdict.firstFrameP95Ms).toBeLessThanOrEqual(FIRST_FRAME_P95_BUDGET_MS);
    expect(verdict.streamDurationMs).toBeGreaterThanOrEqual(MAIN_STREAM_DURATION_MS);
    expect(verdict.frameCount).toBe(6001);
    expect(verdict.maxGapMs).toBe(100);
    expect(verdict).toMatchObject({
      firstFramePassed: true,
      continuityPassed: true,
      cpuPassed: true,
      frameReusePassed: true,
      passed: true,
    });
  });

  it("首帧 P95 超预算、CPU 超 25% 或出现 1.5 s 断流 → 对应项判不通过", () => {
    const timestamps = buildMainStream();
    const slowFirstFrame = evaluateRemoteViewing({
      firstFrameLatenciesMs: [900, 1000, 1200, 1500, 2100, 2200, 2400, 2600, 2800, 3000],
      frameTimestampsMs: timestamps,
      senderCpuPercent: 12,
      viewerSeqs: buildViewerSeqs(timestamps.length),
    });
    expect(slowFirstFrame.firstFrameP95Ms).toBeGreaterThan(FIRST_FRAME_P95_BUDGET_MS);
    expect(slowFirstFrame.firstFramePassed).toBe(false);
    expect(slowFirstFrame.passed).toBe(false);

    const hotSender = evaluateRemoteViewing({
      firstFrameLatenciesMs: [800, 900, 1000],
      frameTimestampsMs: timestamps,
      senderCpuPercent: 31,
      viewerSeqs: buildViewerSeqs(timestamps.length),
    });
    expect(hotSender.cpuPassed).toBe(false);

    const gapped = [...timestamps];
    for (let i = 200; i < gapped.length; i += 1) gapped[i] += 1500;
    const stalled = evaluateRemoteViewing({
      firstFrameLatenciesMs: [800, 900, 1000],
      frameTimestampsMs: gapped,
      senderCpuPercent: 15,
      viewerSeqs: buildViewerSeqs(gapped.length),
    });
    expect(stalled.maxGapMs).toBe(1600);
    expect(stalled.continuityPassed).toBe(false);
  });

  it("观看端拿到的 seq 不一致（未复用同一编码帧）→ frameReusePassed=false", () => {
    const timestamps = buildMainStream(60_000);
    const seqs = buildViewerSeqs(timestamps.length, 3);
    seqs[2][10] = 999;
    const verdict = evaluateRemoteViewing({
      firstFrameLatenciesMs: [900, 1000],
      frameTimestampsMs: timestamps,
      senderCpuPercent: 10,
      viewerSeqs: seqs,
    });
    expect(verdict.frameReusePassed).toBe(false);
    expect(verdict.passed).toBe(false);
  });

  it("broadcastFrame 一次编码多路复用：5 路观看端共享同一帧对象", () => {
    const frame: EncodedFrame = { seq: 42, width: 640, height: 480, capturedAt: 1_700_000_000_000, bytes: new Uint8Array([1, 2, 3]) };
    const deliveries = broadcastFrame(frame, ["v1", "v2", "v3", "v4", "v5"]);
    expect(deliveries).toHaveLength(5);
    expect(new Set(deliveries.map((item) => item.frame)).size).toBe(1);
    expect(deliveries.every((item) => item.frame.seq === 42)).toBe(true);
  });

  it("percentile 使用最近秩（ceil(p*n)-1）", () => {
    expect(percentile([100, 200, 300, 400, 500], 0.95)).toBe(500);
    expect(percentile([100, 200, 300, 400], 0.5)).toBe(200);
    expect(percentile([], 0.95)).toBe(0);
  });
});