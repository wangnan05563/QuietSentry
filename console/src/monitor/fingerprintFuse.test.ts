import { describe, expect, it, vi } from "vitest";
import { createFingerprintFuse, isValidFingerprint, normalizeFingerprint, type SensitiveStateSink } from "./fingerprintFuse";

const PIN = "a".repeat(64);
const OTHER = "b".repeat(64);

function sink(): SensitiveStateSink & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    clearFrames: vi.fn(() => calls.push("frames")),
    clearSnapshots: vi.fn(() => calls.push("snapshots")),
    clearStreamUrls: vi.fn(() => calls.push("stream-urls")),
    clearDeviceDetail: vi.fn(() => calls.push("device-detail")),
  };
}

describe("指纹变更/401 熔断（NFR-PCM-S5）", () => {
  it("指纹一致（忽略大小写/冒号/空格）时继续", () => {
    const fuse = createFingerprintFuse(PIN);
    const colon = PIN.toUpperCase().replace(/(..)/g, "$1:").replace(/:$/, "");
    expect(normalizeFingerprint(colon)).toBe(PIN);
    const decision = fuse.observe({ status: "ok", fingerprint: colon });
    expect(decision).toMatchObject({ tripped: false, action: "continue", reason: null, autoRetry: false });
    expect(fuse.isLatched()).toBe(false);
  });

  it("指纹变化立即停连并锁存，后续 ok 不恢复、不自动重试", () => {
    const fuse = createFingerprintFuse(PIN);
    const tripped = fuse.observe({ status: "ok", fingerprint: OTHER });
    expect(tripped).toMatchObject({ tripped: true, action: "stop", reason: "fingerprint_changed", clearSensitiveState: true, autoRetry: false, latched: true });
    expect(fuse.observe({ status: "ok", fingerprint: PIN })).toMatchObject({ tripped: true, action: "stop" });
  });

  it("设备上报 fingerprint_changed 或 401 均立刻熔断", () => {
    expect(createFingerprintFuse(PIN).observe({ status: "fingerprint_changed" }).reason).toBe("fingerprint_changed");
    const fuse = createFingerprintFuse(PIN);
    expect(fuse.observe({ status: "unauthorized" })).toMatchObject({ tripped: true, action: "stop", reason: "unauthorized", autoRetry: false });
    expect(fuse.getReason()).toBe("unauthorized");
  });

  it("熔断时清除帧/快照/推流地址/设备敏感详情", () => {
    const fuse = createFingerprintFuse(PIN);
    const target = sink();
    fuse.observe({ status: "unauthorized" });
    expect(fuse.clearSensitiveState(target)).toEqual(["frames", "snapshots", "stream-urls", "device-detail"]);
    expect(target.clearFrames).toHaveBeenCalledTimes(1);
    expect(target.clearSnapshots).toHaveBeenCalledTimes(1);
    expect(target.clearStreamUrls).toHaveBeenCalledTimes(1);
    expect(target.clearDeviceDetail).toHaveBeenCalledTimes(1);
  });

  it("仅显式重新配对并提供完整 64 位指纹后可解除锁存", () => {
    const fuse = createFingerprintFuse(PIN);
    fuse.observe({ status: "unauthorized" });
    expect(() => fuse.resetAfterRepair("not-a-fingerprint")).toThrow(/64 位十六进制/);
    expect(fuse.isLatched()).toBe(true);
    const decision = fuse.resetAfterRepair(OTHER);
    expect(decision).toMatchObject({ tripped: false, action: "continue", reason: null, latched: false });
    expect(fuse.observe({ status: "ok", fingerprint: OTHER }).tripped).toBe(false);
  });

  it("指纹格式校验", () => {
    expect(isValidFingerprint(PIN)).toBe(true);
    expect(isValidFingerprint(PIN.slice(0, 62) + "zz")).toBe(false);
    expect(isValidFingerprint("")).toBe(false);
  });
});