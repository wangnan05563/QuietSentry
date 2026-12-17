import { describe, expect, it } from "vitest";
import {
  DIAG_LOG_LIMIT,
  DIAG_SAMPLE_LIMIT,
  DiagnosticExportBlockedError,
  exportDiagnosticBundle,
  scanResidualSecrets,
  type DiagnosticInput,
} from "./diagnostics";

function baseInput(overrides: Partial<DiagnosticInput> = {}): DiagnosticInput {
  return {
    appVersion: "0.2.0",
    platform: "Windows",
    webview: "WebView2",
    devices: [{ name: "后院", host: "192.168.1.45", state: "online", securityMode: "https-pinned", role: "Owner", real: true }],
    eventCount: 2,
    auditCount: 8,
    recentErrors: ["E_ROUTE_UNREACHABLE"],
    ...overrides,
  };
}

describe("诊断包导出（NFR-PCM-S4 / NFR-PCM-08）", () => {
  it("日志截取最近 500 条、采样最近 180 条，Markdown 与 JSON 双格式", () => {
    const logs = Array.from({ length: 800 }, (_, i) => `log-${i} 探测完成`);
    const samples = Array.from({ length: 300 }, (_, i) => ({ ts: i * 2000, ok: true, rttMs: 20 + i, bitrateKbps: 120, heartbeatAt: i * 2000 - 500 }));
    const md = exportDiagnosticBundle(baseInput({ logs, samples }), "markdown");
    expect(md.logCount).toBe(DIAG_LOG_LIMIT);
    expect(md.sampleCount).toBe(DIAG_SAMPLE_LIMIT);
    expect(md.content).toContain("log-799");
    expect(md.content).not.toContain("- log-0 ");
    expect(md.content).toContain("| 598000 | 是 | 319 | 120 | 597500 |");
  });

  it("JSON 诊断包可解析且字段完整", () => {
    const logs = ["启动完成", "token=abcdef12345678 已连接"];
    const samples = [{ ts: 2000, ok: true, rttMs: 31.6, bitrateKbps: 180 }];
    const result = exportDiagnosticBundle(baseInput({ logs, samples }), "json");
    const parsed = JSON.parse(result.content);
    expect(parsed.schema).toBe("quietsentry-diagnostics/1");
    expect(parsed.devices[0].host).toBe("192.168.1.x");
    expect(parsed.logs[0]).toBe("启动完成");
    expect(parsed.logs[1]).not.toContain("abcdef12345678");
    expect(parsed.logs[1]).toContain("[已脱敏]");
    expect(parsed.samples[0]).toEqual({ ts: 2000, ok: true, rttMs: 32, bitrateKbps: 180 });
    expect(parsed.counts).toMatchObject({ managedDevices: 1, demoDevices: 0, logs: 2, samples: 1 });
    expect(result.residualHits).toEqual([]);
  });

  it("导出前二次扫描命中即中止导出", () => {
    expect(() => exportDiagnosticBundle(baseInput({ logs: ["access_token=leak12345"] }), "json")).toThrow(DiagnosticExportBlockedError);
    expect(() => exportDiagnosticBundle(baseInput({ logs: ["access_token=leak12345"] }), "markdown")).toThrow(/二次扫描/);
    expect(scanResidualSecrets("t", "正常文本 rtt=20ms")).toEqual([]);
    expect(scanResidualSecrets("t", "Bearer eyJhbGciOiJIUzI1NiJ9")).toContain("t:bearer-header");
  });

  it("500 条日志 + 180 条采样导出耗时 ≤ 500ms", () => {
    const logs = Array.from({ length: 500 }, (_, i) => `2026-12-17T11:00:${String(i % 60).padStart(2, "0")} 设备 192.168.1.45 探测 rtt=${20 + (i % 40)}ms ok`);
    const samples = Array.from({ length: 180 }, (_, i) => ({ ts: i * 2000, ok: true, rttMs: 25, bitrateKbps: 150, heartbeatAt: i * 2000 }));
    for (const format of ["markdown", "json"] as const) {
      const started = performance.now();
      const result = exportDiagnosticBundle(baseInput({ logs, samples }), format);
      const elapsed = performance.now() - started;
      expect(result.logCount).toBe(500);
      expect(result.sampleCount).toBe(180);
      expect(result.bytes).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(500);
    }
  });
});

