import { describe, expect, it } from "vitest";
import {
  beginColdStart,
  cachePreviewFrame,
  coldStartVerdict,
  finishColdStart,
  frameVaultStats,
  markColdStart,
  monitorAuditTrail,
  pcFrameVault,
  pcResourceManager,
  performMonitorAction,
  recordChartRedraw,
  registerPcResource,
  releasePcResources,
  currentSoakVerdict,
} from "./runtimeBridge";

describe("NFR 运行期桥接（T09168）", () => {
  it("预览帧进入仅内存帧仓且清空后返回空仓", () => {
    expect(cachePreviewFrame({ jpegBase64: "AQIDBA==", width: 640, height: 480 })).toBe(true);
    expect(pcFrameVault.size()).toBeGreaterThan(0);
    expect(pcFrameVault.getStats().persisted).toBe(false);
    pcFrameVault.clear();
    expect(pcFrameVault.size()).toBe(0);
    expect(frameVaultStats().uploads).toBe(0);
  });

  it("资源管理器按顺序释放并计量耗时", async () => {
    let closed = 0;
    registerPcResource({ kind: "camera", id: "camera-test", close: () => { closed += 1; } });
    const report = await releasePcResources("camera_off");
    expect(closed).toBe(1);
    expect(report.withinDeadline).toBe(true);
    expect(pcResourceManager.count("camera")).toBe(0);
  });

  it("权限矩阵审计：远程拒绝本机专用动作，本机允许", () => {
    const local = performMonitorAction("local", "start_node", "test");
    expect(local.allowed).toBe(true);
    const remote = performMonitorAction("remote", "stop_node", "test");
    expect(remote.allowed).toBe(false);
    expect(remote.record.result).toBe("denied");
    expect(monitorAuditTrail.size()).toBeGreaterThanOrEqual(2);
  });

  it("图表重绘判定：30 点、≤8ms 帧耗时通过", () => {
    let verdict = recordChartRedraw(1.5, 0, 60);
    for (let i = 1; i < 32; i += 1) verdict = recordChartRedraw(1.2, 30, 60);
    expect(verdict.pointCount).toBe(30);
    expect(verdict.frameMsP95).toBeLessThanOrEqual(8);
    expect(verdict.rendererPassed).toBe(true);
  });

  it("冷启动打点与 24h soak 判定（当前样本不足 24h 明确判未达标）", () => {
    beginColdStart();
    markColdStart("processStart");
    markColdStart("firstPaint");
    markColdStart("overviewInteractive");
    const run = finishColdStart();
    expect(run.interactiveMs).toBeGreaterThanOrEqual(0);
    const verdict = coldStartVerdict();
    expect(verdict.sufficientSamples).toBe(false);
    const soak = currentSoakVerdict();
    expect(soak.checks.duration).toBe(false);
  });
});