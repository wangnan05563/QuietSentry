import { describe, expect, it } from "vitest";
import { precheckPause, requestPause } from "./pauseStore";

describe("T06721 Owner 暂停前置校验", () => {
  it("Owner 在线设备允许暂停", async () => {
    const verdict = await precheckPause("Owner", "online");
    expect(verdict.allowed).toBe(true);
    expect(verdict.code).toBe("ok");
  });

  it("非在线状态拒绝", async () => {
    const verdict = await precheckPause("Owner", "paused");
    expect(verdict.allowed).toBe(false);
    expect(verdict.code).toBe("device_not_online");
  });
});

describe("T06722 暂停传输约束", () => {
  it("HTTP-only 端口直接拒绝，不发暂停指令", async () => {
    await expect(requestPause("192.168.1.42", 8080)).rejects.toThrow("http_only");
  });

  it("没有真实传输通道时不伪造成功", async () => {
    await expect(requestPause("192.168.1.42", 8443)).rejects.toThrow("no_transport");
  });
});
