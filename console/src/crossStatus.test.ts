import { describe, expect, it } from "vitest";
import { describeError, errorText, stateAction, stateLabel } from "./crossStatus";

describe("cross-end status and error codes", () => {
  it("统一状态覆盖未知到错误", () => {
    expect(stateLabel("discovering")).toBe("发现中");
    expect(stateAction("auth_expired")).toContain("重新配对");
    expect(stateAction("insecure")).toContain("HTTPS");
  });

  it("错误码带用户可执行动作", () => {
    const descriptor = describeError("E_ROUTE_UNREACHABLE");
    expect(descriptor.title).toBe("路由不可达");
    expect(descriptor.action).toContain("局域网");
    expect(descriptor.recovery).toContain("VPN");
  });

  it("未知错误码不吞掉原文", () => {
    const descriptor = describeError("E_VENDOR_42");
    expect(descriptor.code).toBe("E_VENDOR_42");
    expect(descriptor.action).toContain("诊断包");
  });

  it("空错误码回退可重试动作", () => {
    expect(errorText(null)).toContain("重试");
  });
});
