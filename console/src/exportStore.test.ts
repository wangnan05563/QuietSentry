import { describe, expect, it } from "vitest";
import { auditToText, csvCell, eventsToCsv } from "./exportStore";
import type { AuditEntry, Device, SecurityEvent } from "./types";

const device = { id: 1, name: "前门,东侧", host: "192.168.1.42", port: 8443 } as Device;
const event = {
  id: 101,
  occurredAt: "今天 14:32:18",
  deviceId: 1,
  type: "person",
  confidence: 96,
  locked: true,
  read: false,
  clipAvailable: true,
} as SecurityEvent;
const audit = { id: 1, at: "10:01", action: "导出事件", result: "成功" } as AuditEntry;

describe("T06725 导出事件与审计", () => {
  it("CSV 转义逗号、引号与换行", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(3)).toBe("3");
  });

  it("事件 CSV 含设备地址与完整字段，UTF-8 BOM + CRLF", () => {
    const csv = eventsToCsv([event], [device]);
    expect(csv.startsWith("\ufeff")).toBe(true);
    expect(csv).toContain('"前门,东侧"');
    expect(csv).toContain("192.168.1.42:8443");
    expect(csv).toContain("事件ID,时间,设备,地址,类型,置信度,锁定,可回放,已读");
    expect(csv.split("\r\n").length).toBe(3);
  });

  it("审计导出不包含令牌字段", () => {
    const text = auditToText([audit]);
    expect(text).toContain("QuietSentry Console 脱敏审计");
    expect(text).toContain("10:01 | 导出事件 | 成功");
    expect(text).not.toContain("token");
  });
});
