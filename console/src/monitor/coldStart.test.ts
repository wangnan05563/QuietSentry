import { describe, expect, it } from "vitest";
import { STARTUP_BUDGET } from "../performanceMetrics";
import {
  COLD_START_BUDGET,
  COLD_START_MIN_RUNS,
  breakdownColdStart,
  createColdStartRecorder,
  evaluateColdStart,
  slowestColdStartRun,
  type ColdStartRun,
} from "./coldStart";

function makeRun(interactiveMs: number): ColdStartRun {
  return {
    phaseTimestampsMs: {
      processStart: 40,
      windowCreated: 320,
      firstPaint: Math.round(interactiveMs * 0.6),
      overviewInteractive: interactiveMs,
    },
    interactiveMs,
  };
}

describe("冷启动到总览可交互（NFR-PCM-03）", () => {
  it("口径与 PC 基线 NFR-01 同源：预算复用 STARTUP_BUDGET（p95 2000 ms / max 3000 ms）", () => {
    expect(COLD_START_BUDGET).toBe(STARTUP_BUDGET);
    expect(COLD_START_BUDGET.p95).toBe(2000);
    expect(COLD_START_BUDGET.max).toBe(3000);
    expect(COLD_START_MIN_RUNS).toBe(30);
  });

  it("冷启动打点记录器：累计耗时、重复打点取首次、breakdown 增量之和等于总耗时", () => {
    let clock = 1000;
    const recorder = createColdStartRecorder(() => clock);
    recorder.begin();
    clock += 40;
    recorder.mark("processStart");
    clock += 280;
    recorder.mark("windowCreated");
    clock += 500;
    recorder.mark("firstPaint");
    recorder.mark("firstPaint"); // 重复打点不覆盖
    clock += 700;
    recorder.mark("overviewInteractive");
    const run = recorder.finish();
    expect(run.interactiveMs).toBe(1520);
    expect(run.phaseTimestampsMs).toEqual({ processStart: 40, windowCreated: 320, firstPaint: 820, overviewInteractive: 1520 });

    const rows = breakdownColdStart(run);
    expect(rows.map((row) => row.phase)).toEqual(["processStart", "windowCreated", "firstPaint", "overviewInteractive"]);
    expect(rows.reduce((sum, row) => sum + row.deltaMs, 0)).toBe(1520);
    expect(rows[3].deltaMs).toBe(700);
  });

  it("30 次冷启动样本 P95 ≤ 2.0 s 且 max ≤ 3.0 s → 通过", () => {
    const runs = Array.from({ length: 30 }, (_, i) => makeRun(900 + i * 30)); // 900–1770 ms
    const verdict = evaluateColdStart(runs);
    expect(verdict.runs).toBe(30);
    expect(verdict.sufficientSamples).toBe(true);
    expect(verdict.p95Ms).toBeLessThanOrEqual(2000);
    expect(verdict.maxMs).toBe(1770);
    expect(verdict).toMatchObject({ p95Passed: true, maxPassed: true, passed: true });
  });

  it("样本不足 30 次、P95 超 2000 ms 或单次超 3000 ms → 不通过", () => {
    const twentyNine = Array.from({ length: 29 }, () => makeRun(1200));
    expect(evaluateColdStart(twentyNine)).toMatchObject({ sufficientSamples: false, passed: false });

    const p95Over = Array.from({ length: 30 }, (_, i) => makeRun(i < 20 ? 1500 : 2100));
    const p95Verdict = evaluateColdStart(p95Over);
    expect(p95Verdict.p95Ms).toBe(2100);
    expect(p95Verdict.p95Passed).toBe(false);
    expect(p95Verdict.passed).toBe(false);

    const maxOver = [...Array.from({ length: 29 }, () => makeRun(1400)), makeRun(3100)];
    const maxVerdict = evaluateColdStart(maxOver);
    expect(maxVerdict.p95Ms).toBeLessThanOrEqual(2000);
    expect(maxVerdict.maxMs).toBe(3100);
    expect(maxVerdict.maxPassed).toBe(false);
    expect(maxVerdict.passed).toBe(false);

    expect(evaluateColdStart([]).passed).toBe(false);
  });

  it("slowestColdStartRun 定位最慢样本", () => {
    const runs = [makeRun(1200), makeRun(2800), makeRun(1500)];
    expect(slowestColdStartRun(runs)).toEqual({ index: 1, interactiveMs: 2800 });
    expect(slowestColdStartRun([])).toBeNull();
  });
});