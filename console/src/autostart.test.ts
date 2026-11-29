import { describe, expect, it } from "vitest";
import { autostartMessage } from "./autostart";

describe("autostart status", () => {
  it("已注册时说明登录启动", () => {
    expect(
      autostartMessage({ enabled: true, supported: true, reason: "registry_run", command: '"C:\\qs.exe"' }),
    ).toContain("登录启动项");
  });

  it("移除后说明已清理", () => {
    expect(autostartMessage({ enabled: false, supported: true, reason: "registry_absent" })).toContain("已移除");
  });

  it("浏览器模式不写注册表", () => {
    expect(
      autostartMessage({ enabled: false, supported: false, reason: "browser_preview" }),
    ).toContain("不支持");
  });
});
