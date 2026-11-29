import { describe, expect, it } from "vitest";
import { authorizationSummary, seedAuthorizations } from "./authorization";

describe("T06726 设备授权列表", () => {
  it("每台设备至少一个 Owner，最多 5 个身份", () => {
    const records = seedAuthorizations(1, 1);
    expect(records).toHaveLength(1);
    expect(records[0].role).toBe("Owner");
    expect(records[0].current).toBe(true);

    expect(seedAuthorizations(2, 5)).toHaveLength(5);
    expect(seedAuthorizations(3, 0)).toHaveLength(1);
  });

  it("身份统计按角色计数", () => {
    const records = seedAuthorizations(4, 4);
    expect(authorizationSummary(records)).toBe("Owner 1 · Member 2 · Guest 1");
  });

  it("限时 Guest 带有效期", () => {
    const guest = seedAuthorizations(5, 5).find((record) => record.role === "Guest");
    expect(guest?.expiresAt).toContain("限时");
  });
});
