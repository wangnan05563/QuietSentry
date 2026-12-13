import { describe, expect, it } from "vitest";
import { initialDevices, initialEvents } from "./data";
import {
  CONSOLE_DEVICE_LIMIT,
  canAddStream,
  canExportSnapshot,
  canPauseCapture,
  filterEvents,
  isCachedFrame,
  managedDeviceCount,
  quotaPercent,
  roleCan,
  validatePairing,
} from "./domain";
import type { Preferences } from "./types";

describe("pairing validation", () => {
  it("accepts a valid six-digit pairing request on HTTPS", () => {
    expect(validatePairing("192.168.1.42", 8443, "123456", 2)).toBeNull();
  });

  it("rejects HTTP-only ports and malformed codes", () => {
    expect(validatePairing("192.168.1.42", 8080, "123456", 2)).toBe("http_only");
    expect(validatePairing("192.168.1.42", 8443, "12345", 2)).toBe("code_invalid");
    expect(validatePairing("192.168.1.42", 70000, "123456", 2)).toBe("port_invalid");
  });

  it("enforces the five-device console limit", () => {
    expect(validatePairing("192.168.1.42", 8443, "123456", CONSOLE_DEVICE_LIMIT)).toBe("device_limit");
  });
});

describe("device rules", () => {
  it("counts only paired real devices toward the five-device limit", () => {
    expect(managedDeviceCount(initialDevices)).toBe(0);
    expect(
      managedDeviceCount([...initialDevices, { ...initialDevices[0], id: 100, real: true }]),
    ).toBe(1);
  });

  it("allows pause only for an online owner", () => {
    expect(canPauseCapture(initialDevices[0])).toBe(true);
    expect(canPauseCapture(initialDevices[2])).toBe(false);
    expect(canPauseCapture({ ...initialDevices[2], role: "Owner", state: "offline" })).toBe(false);
  });

  it("marks offline, paused, masked or cached mode as cached frame", () => {
    expect(isCachedFrame(initialDevices[0], "cached")).toBe(true);
    expect(isCachedFrame(initialDevices[0], "live")).toBe(false);
    expect(isCachedFrame(initialDevices[3], "live")).toBe(true);
  });

  it("limits simultaneous streams to four", () => {
    expect(canAddStream(3)).toBe(true);
    expect(canAddStream(4)).toBe(false);
  });

  it("separates Owner, Member and Guest capabilities", () => {
    expect(roleCan("Owner", "pause_capture")).toBe(true);
    expect(roleCan("Member", "pause_capture")).toBe(false);
    expect(roleCan("Guest", "pause_capture")).toBe(false);
    expect(roleCan("Owner", "manage_authorizations")).toBe(true);
    expect(roleCan("Member", "manage_authorizations")).toBe(false);
    expect(roleCan("Member", "export_snapshot")).toBe(true);
    expect(roleCan("Guest", "export_snapshot")).toBe(false);
    expect(roleCan("Guest", "export_events")).toBe(false);
    expect(canExportSnapshot({ ...initialDevices[2], masked: false })).toBe(true);
    expect(canExportSnapshot({ ...initialDevices[2], role: "Guest" })).toBe(false);
    expect(canExportSnapshot({ ...initialDevices[2], masked: true })).toBe(false);
  });
});

describe("event filters", () => {
  it("filters by device name and type", () => {
    expect(filterEvents(initialEvents, initialDevices, "前门", "person")).toHaveLength(1);
    expect(filterEvents(initialEvents, initialDevices, "", "motion")).toHaveLength(1);
    expect(filterEvents(initialEvents, initialDevices, "不存在", "all")).toHaveLength(0);
  });
});

describe("cache quota", () => {
  it("reports a bounded percentage", () => {
    const prefs: Preferences = {
      startAtLogin: false,
      notifications: true,
      cacheQuotaGb: 10,
      cacheUsedGb: 2.4,
      role: "Owner",
    };
    expect(quotaPercent(prefs)).toBe(24);
    expect(quotaPercent({ ...prefs, cacheUsedGb: 50 })).toBe(100);
  });
});
