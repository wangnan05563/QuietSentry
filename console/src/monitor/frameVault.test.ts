import { describe, expect, it } from "vitest";
import {
  FRAME_VAULT_MAX_FRAMES,
  FrameOrSecretLeakError,
  assertNoFrameOrQueryLeak,
  createFrameVault,
  scanFrameLeak,
  scanQuerySecrets,
} from "./frameVault";

const mainMeta = { lens: "main" as const, width: 640, height: 480, capturedAt: 1_700_000_000_000, seq: 1 };
const subMeta = { lens: "sub" as const, width: 320, height: 240, capturedAt: 1_700_000_000_000, seq: 1 };

describe("frameVault 画面内存隔离（NFR-PCM-S10）", () => {
  it("帧只在内存：不落盘、不上传，getLatest 返回副本且 clear 清零字节", () => {
    const vault = createFrameVault();
    const input = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    vault.put(mainMeta, input);

    expect(vault.size()).toBe(1);
    const stats = vault.getStats();
    expect(stats).toMatchObject({ memoryOnly: true, persisted: false, uploads: 0, diskWrites: 0, frames: 1 });
    expect(stats.bytes).toBe(8);

    // 入仓副本与调用方缓冲互不影响
    input.fill(0);
    const latest = vault.getLatest("main");
    expect(latest?.meta.lens).toBe("main");
    expect(Array.from(latest?.bytes ?? [])).toEqual([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

    vault.clear();
    expect(vault.size()).toBe(0);
    expect(vault.getStats().bytes).toBe(0);
    expect(vault.getLatest("main")).toBeNull();
    expect(vault.hasResidualBytes()).toBe(false);
  });

  it("超出容量淘汰最旧帧并计数，默认容量为 4 帧", () => {
    const vault = createFrameVault();
    expect(vault.getStats().capacity).toBe(FRAME_VAULT_MAX_FRAMES);
    for (let seq = 1; seq <= 6; seq += 1) {
      vault.put({ ...subMeta, seq }, new Uint8Array([seq, seq, seq, seq]));
    }
    expect(vault.size()).toBe(FRAME_VAULT_MAX_FRAMES);
    expect(vault.getStats().dropped).toBe(2);
    expect(vault.getLatest("sub")?.meta.seq).toBe(6);
    expect(vault.snapshotMeta().map((meta) => meta.seq)).toEqual([3, 4, 5, 6]);
  });

  it("scanFrameLeak 命中 data:image / JPEG / PNG / BMP 特征，纯净文本不误报", () => {
    expect(scanFrameLeak("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD")).not.toHaveLength(0);
    expect(scanFrameLeak("/9j/4AAQSkZJRgABAQAAAQABAAD")).not.toHaveLength(0);
    expect(scanFrameLeak("iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB")).not.toHaveLength(0);
    expect(scanFrameLeak("Qk1mAAAAAAAAAAAAAA")).not.toHaveLength(0);
    expect(scanFrameLeak("--quietsentry-frame")).not.toHaveLength(0);
    expect(scanFrameLeak("设备在线，rttMs=42，日志正常")).toHaveLength(0);
  });

  it("scanQuerySecrets 命中 ?token= / 配对码，assertNoFrameOrQueryLeak 抛错", () => {
    expect(scanQuerySecrets("GET /api/live?token=abc123XYZ&quality=main").map((hit) => hit.rule)).toContain("query-secret");
    expect(scanQuerySecrets("pairCode=123456").map((hit) => hit.rule)).toContain("kv-secret");
    expect(scanQuerySecrets("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9")).not.toHaveLength(0);
    expect(scanQuerySecrets("最近错误码 E_ROUTE_UNREACHABLE")).toHaveLength(0);

    expect(() => assertNoFrameOrQueryLeak("日志：GET /api/live?token=abc123XYZ")).toThrow(FrameOrSecretLeakError);
    expect(() => assertNoFrameOrQueryLeak("日志：data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAAB")).toThrow(
      FrameOrSecretLeakError,
    );
    expect(() => assertNoFrameOrQueryLeak("日志：探测成功 rttMs=42")).not.toThrow();
  });
});