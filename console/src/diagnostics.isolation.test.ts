import { describe, expect, it } from "vitest";
import {
  DiagnosticExportBlockedError,
  exportDiagnosticBundle,
  redactText,
  scanResidualSecrets,
} from "./diagnostics";

const baseInput = {
  appVersion: "0.1.0",
  platform: "Windows",
  webview: "WebView2",
  devices: [
    { name: "本机 · PC 摄像头", host: "192.168.1.45", state: "online" as const, securityMode: "https-pinned" as const, role: "Owner" },
  ],
  eventCount: 3,
  auditCount: 9,
  recentErrors: [],
};

describe("diagnostics 画面隔离与脱敏（NFR-PCM-S10 / S4）", () => {
  it("redactText 脱敏 ?token= 与配对码，同时保留后续查询参数", () => {
    const redacted = redactText("GET /api/live?token=s3cr3tValue&quality=main 配对码: 654321");
    expect(redacted).not.toContain("s3cr3tValue");
    expect(redacted).not.toContain("654321");
    expect(redacted).toContain("quality=main");
    expect(redacted).toContain("[已脱敏]");
  });

  it("导出诊断包：日志逐行脱敏后二次扫描通过，JSON 声明不含帧数据", () => {
    const bundle = exportDiagnosticBundle(
      {
        ...baseInput,
        logs: [
          "INFO E_CAM_VIEWER_JOIN 观看端 10.0.0.x 接入",
          "WARN GET /api/snapshot?token=leakMeNot&quality=main 200",
          "WARN pairCode=123456 已刷新",
        ],
        samples: [{ ts: 1_700_000_000_000, ok: true, rttMs: 12 }],
      },
      "markdown",
    ).content;
    expect(bundle).not.toContain("leakMeNot");
    expect(bundle).not.toContain("123456");
    expect(bundle).toContain("已脱敏");
    expect(scanResidualSecrets(bundle)).toHaveLength(0);

    const json = JSON.parse(
      exportDiagnosticBundle({ ...baseInput, logs: ["INFO E_PROBE_OK"], samples: [] }, "json").content,
    ) as { header: string; containsFrameData: boolean; schema: string };
    expect(json.header).toBe("已脱敏");
    expect(json.containsFrameData).toBe(false);
    expect(json.schema).toBe("quietsentry-diagnostics/1");
  });

  it("日志里混入帧数据（data:image / JPEG base64）时导出被中止", () => {
    expect(() =>
      exportDiagnosticBundle({
        ...baseInput,
        logs: ["DEBUG frame=data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD"],
      }),
    ).toThrow(DiagnosticExportBlockedError);
    expect(() =>
      exportDiagnosticBundle({
        ...baseInput,
        recentErrors: ["/9j/4AAQSkZJRgABAQAAAQABAAD"],
      }),
    ).toThrow(DiagnosticExportBlockedError);
  });

  it("二次扫描对干净导出返回空命中", () => {
    expect(scanResidualSecrets("# 诊断包\n- 状态：online\n- rttMs=42")).toEqual([]);
    expect(scanResidualSecrets("token 字段已替换为 token=[已脱敏]")).toEqual([]);
  });
});