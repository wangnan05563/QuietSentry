import { describe, expect, it } from "vitest";
import { parsePrivacyStatus, privacyBadge } from "./privacy";

describe("T06728 隐私遮罩状态", () => {
  it("masked=true 显示遮罩且不当作连接故障", () => {
    const status = parsePrivacyStatus('{"masked":true,"paused":false,"running":true}');
    expect(status.state).toBe("masked");
    expect(status.note).toContain("不是连接故障");
    expect(privacyBadge(status.state).tone).toBe("warn");
  });

  it("字段缺失时未知，不猜正常", () => {
    const status = parsePrivacyStatus('{"paused":false}');
    expect(status.state).toBe("unknown");
    expect(status.note).toContain("不能推断正常");
    expect(privacyBadge(status.state).label).toBe("遮罩未知");
  });

  it("非法 JSON 返回 unknown", () => {
    expect(parsePrivacyStatus("oops").state).toBe("unknown");
    expect(privacyBadge("normal")).toEqual({ label: "无遮罩", tone: "ok" });
  });
});
