import { describe, expect, it } from "vitest";
import { createFrameMeter, isStreamLive, realDeviceStreamKey, streamStateLabel } from "./realDeviceStream";

describe("realDeviceStreamKey", () => {
  it("matches the Rust registry key", () => {
    expect(realDeviceStreamKey("127.0.0.1", 18444)).toBe("127.0.0.1:18444");
  });
});

describe("createFrameMeter", () => {
  it("counts frames inside the sliding window", () => {
    const meter = createFrameMeter(1000);
    meter.push(0);
    meter.push(200);
    meter.push(400);
    expect(meter.fps(400)).toBe(3);
    expect(meter.fps(1500)).toBe(0);
  });

  it("keeps at most the window worth of frames", () => {
    const meter = createFrameMeter(1000);
    for (let index = 0; index <= 20; index += 1) meter.push(index * 100);
    expect(meter.fps(2000)).toBe(11);
    meter.reset();
    expect(meter.fps(2000)).toBe(0);
  });
});

describe("stream state helpers", () => {
  it("only streaming counts as live", () => {
    expect(isStreamLive("streaming")).toBe(true);
    expect(isStreamLive("reconnecting")).toBe(false);
    expect(isStreamLive(undefined)).toBe(false);
  });

  it("explains fallback and failure states", () => {
    expect(streamStateLabel("streaming")).toContain("MJPEG");
    expect(streamStateLabel("reconnecting", "网络中断")).toContain("网络中断");
    expect(streamStateLabel("failed", "授权过期")).toContain("授权过期");
    expect(streamStateLabel(undefined)).toBe("快照轮询");
  });
});
