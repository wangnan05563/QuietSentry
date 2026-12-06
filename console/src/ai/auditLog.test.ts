import { describe, expect, it } from "vitest";
import { AiAuditLog, assertNoPlaintextSecret, redact } from "./auditLog";

const DAY = 24 * 3600 * 1000;

describe("AI 审计脱敏", () => {
  it("移除 base64 原图与密钥", () => {
    const raw =
      'call data:image/jpeg;base64,AAAA1111BBBB2222 with key sk-abcdefgh12345678 and Bearer abc.def.ghi api_key="secret-value"';
    const clean = redact(raw);
    expect(clean).not.toContain("base64");
    expect(clean).not.toContain("sk-abcdefgh");
    expect(clean).not.toContain("secret-value");
    expect(clean).not.toContain("abc.def.ghi");
    expect(clean).toContain("[image]");
    expect(assertNoPlaintextSecret(clean)).toBe(true);
  });
});

describe("AI 审计日志", () => {
  it("写入时自动脱敏 detail", () => {
    const log = new AiAuditLog(() => 1_000);
    const entry = log.append({
      actor: "user",
      action: "ai.enable",
      result: "ok",
      detail: "token=sk-live-1234567890",
    });
    expect(entry.id).toBe(1);
    expect(entry.detail).not.toContain("sk-live");
  });

  it("按自然月汇总成本，跨月不计入", () => {
    const jan = new Date(2026, 0, 15).getTime();
    const feb = new Date(2026, 1, 2).getTime();
    const log = new AiAuditLog(() => feb);
    log.recordCost("cloud-vlm", 1.2, jan);
    log.recordCost("cloud-vlm", 0.8, feb);
    log.recordCost("cloud-vlm", 0.5, feb);
    expect(log.monthTotalCny(feb)).toBeCloseTo(1.3);
    expect(log.modelTotalCny("cloud-vlm")).toBeCloseTo(2.5);
  });

  it("按保留期裁剪并返回删除条数", () => {
    const now = 100 * DAY;
    const log = new AiAuditLog(() => now);
    log.append({ actor: "system", action: "old", result: "ok", at: now - 100 * DAY });
    log.append({ actor: "system", action: "fresh", result: "ok", at: now - DAY });
    log.recordCost("local", 0.1, now - 100 * DAY);
    expect(log.prune(90, now)).toBe(2);
    expect(log.list().map((e) => e.action)).toEqual(["fresh"]);
  });

  it("导出 JSONL 不含原图", () => {
    const log = new AiAuditLog(() => 0);
    log.append({ actor: "system", action: "observe", result: "ok", detail: "data:image/png;base64,ZZZZ" });
    const jsonl = log.exportJsonl();
    expect(jsonl).toContain('"action":"observe"');
    expect(jsonl).not.toContain("base64");
  });
});
