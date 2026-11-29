import { describe, expect, it } from "vitest";
import { saveSnapshot, snapshotReason } from "./snapshotStore";

const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0x01, 0xff, 0xd9));

describe("T06720 保存快照", () => {
  it("浏览器模式保存完整 JPEG 并返回字节数", async () => {
    const receipt = await saveSnapshot("前门", "2026-11-29 10:01:02", jpeg);
    expect(receipt.bytes).toBe(5);
    expect(receipt.filename).toContain("前门");
  });

  it("无帧时给出明确原因，不生成占位图", async () => {
    await expect(saveSnapshot("前门", "2026-11-29 10:01:02", "")).rejects.toThrow("no_frame");
    expect(snapshotReason(new Error("no_frame: x"))).toBe("当前没有可保存的画面，请先打开实时流。");
  });

  it("拒绝不完整帧", async () => {
    await expect(saveSnapshot("前门", "2026-11-29 10:01:02", btoa("ab"))).rejects.toThrow("invalid_frame");
    expect(snapshotReason(new Error("invalid_frame: x"))).toBe("当前帧不是完整 JPEG，无法保存。");
  });
});
