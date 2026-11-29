import { describe, expect, it } from "vitest";
import { decideNotification, notificationMessage } from "./notifications";

describe("notification policy", () => {
  it("关闭系统通知时回退应用内事件", () => {
    const result = decideNotification(false, "有人靠近", "后院设备");
    expect(result.shown).toBe(false);
    expect(result.fallback).toBe(true);
    expect(notificationMessage(result)).toContain("事件中心");
  });

  it("空标题或正文不发通知", () => {
    const result = decideNotification(true, " ", "后院设备");
    expect(result.reason).toContain("notification_empty");
    expect(notificationMessage(result)).toContain("应用内");
  });

  it("系统通知不可用时明确回退", () => {
    expect(
      notificationMessage({ shown: false, fallback: true, reason: "toast_not_available: 系统通知不可用" }),
    ).toContain("回退到应用内事件中心");
  });
});
