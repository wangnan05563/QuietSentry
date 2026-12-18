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

  it("免打扰压制非紧急通知，紧急通知放行", () => {
    const at = new Date(2026, 0, 1, 23, 0).getTime();
    const quiet = { start: "22:00", end: "07:00" };
    const suppressed = decideNotification(true, "设备离线", "客厅设备离线", { quietHours: quiet, now: at });
    expect(suppressed.shown).toBe(false);
    expect(suppressed.reason).toContain("quiet_hours");
    expect(notificationMessage(suppressed)).toContain("免打扰");
    const urgent = decideNotification(true, "授权过期", "客厅设备授权过期", { quietHours: quiet, now: at, urgent: true });
    expect(urgent.reason).not.toContain("quiet_hours");
    expect(decideNotification(true, "设备离线", "客厅设备离线", { quietHours: quiet, now: new Date(2026, 0, 1, 12, 0).getTime() }).reason).not.toContain(
      "quiet_hours",
    );
  });

  it("通知失败时降级回退应用内", () => {
    expect(
      notificationMessage({ shown: false, fallback: true, reason: "toast_spawn_failed: 系统通知发送失败（拒绝访问）" }),
    ).toContain("系统通知不可用");
  });
});
