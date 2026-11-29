import { describe, expect, it } from "vitest";
import { buildDiagnosticBundle, maskHost, redactText } from "./diagnostics";

describe("diagnostics redaction", () => {
  it("脱敏配对码、令牌与长摘要", () => {
    const text = redactText("pairing=123456 token: abcdef Bearer eyJhbGciOiJIUzI1NiJ9 0123456789abcdef0123456789abcdef");
    expect(text).not.toContain("123456");
    expect(text).not.toContain("abcdef");
    expect(text).toContain("[已脱敏]");
  });

  it("IPv4 只保留前三段", () => {
    expect(maskHost("192.168.1.45")).toBe("192.168.1.x");
    expect(maskHost("https://user:pass@example.local:8443/api")).toContain("[已脱敏]@example.local");
  });

  it("诊断包不含媒体与凭据", () => {
    const bundle = buildDiagnosticBundle({
      appVersion: "0.1.0",
      platform: "Windows",
      webview: "WebView2",
      devices: [
        { name: "后院", host: "192.168.1.45", state: "masked", securityMode: "https-pinned", role: "Owner" },
      ],
      eventCount: 2,
      auditCount: 8,
      recentErrors: ["E_ROUTE_UNREACHABLE"],
    });
    expect(bundle).toContain("192.168.1.x");
    expect(bundle).not.toContain("192.168.1.45");
    expect(bundle).toContain("媒体文件");
    expect(bundle).toContain("凭据");
    expect(bundle).toContain("E_ROUTE_UNREACHABLE");
  });

  it("空设备也生成可读诊断", () => {
    const bundle = buildDiagnosticBundle({
      appVersion: "0.1.0",
      platform: "Windows",
      webview: "WebView2",
      devices: [],
      eventCount: 0,
      auditCount: 0,
      recentErrors: [],
    });
    expect(bundle).toContain("暂无设备");
    expect(bundle).toContain("无最近错误");
  });
});
