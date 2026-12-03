import { describe, expect, it } from "vitest";
import { checkUpdate, compareVersions, isHttpsUrl, isSha256 } from "./update";

const base = {
  version: "0.2.0",
  url: "https://updates.example.local/quietsentry-0.2.0.msi",
  sha256: "a".repeat(64),
  signature: "tauri-signature",
};

describe("update gate", () => {
  it("HTTPS、摘要、签名齐备才允许更新并要求确认", () => {
    const result = checkUpdate("0.1.0", base);
    expect(result.state).toBe("available");
    expect(result.requiresUserConfirm).toBe(true);
    expect(result.reason).toContain("退出");
  });

  it("拒绝 HTTP 分发", () => {
    const result = checkUpdate("0.1.0", { ...base, url: "http://updates.example.local/a.msi" });
    expect(result.state).toBe("rejected");
    expect(result.reason).toContain("HTTPS");
  });

  it("拒绝降级版本", () => {
    const result = checkUpdate("0.3.0", base);
    expect(result.state).toBe("rejected");
    expect(result.action).toContain("降级");
  });

  it("缺少签名或摘要即拒绝", () => {
    expect(checkUpdate("0.1.0", { ...base, signature: " " }).reason).toContain("签名不可关闭");
    expect(checkUpdate("0.1.0", { ...base, sha256: "short" }).reason).toContain("SHA-256");
  });

  it("语义版本比较与格式校验", () => {
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersions("1.10.0", "1.2.0")).toBe(1);
    expect(compareVersions("bad", "1.0.0")).toBeNull();
    expect(isHttpsUrl("https://a.local/x")).toBe(true);
    expect(isSha256("b".repeat(64))).toBe(true);
  });

  it("构建补丁后缀参与版本比较", () => {
    expect(compareVersions("0.1.0-20261203.2", "0.1.0")).toBe(1);
    expect(compareVersions("0.1.0-20261203.2", "0.1.0-20261203.1")).toBe(1);
    expect(compareVersions("0.1.0-20261203.2", "0.1.0-20261203.2")).toBe(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.1")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
  });

  it("同版本无需更新", () => {
    expect(checkUpdate("0.2.0", base).state).toBe("up_to_date");
  });
});
