/**
 * 冷启动到总览可交互口径（PRD v1.2 §11.1 NFR-PCM-03 / G-03）。
 *
 * 口径：冷启动到总览可交互 P95 ≤ 2.0 s（30 次），与 PC 基线 NFR-01 同口径
 * （复用 `performanceMetrics.ts` 的 `STARTUP_BUDGET { p95: 2000, max: 3000 }` 与 `percentile`）。
 */

import { STARTUP_BUDGET, percentile, type Budget } from "../performanceMetrics";

export const COLD_START_BUDGET: Budget = STARTUP_BUDGET;
export const COLD_START_MIN_RUNS = 30;

export const COLD_START_PHASES = ["processStart", "windowCreated", "firstPaint", "overviewInteractive"] as const;
export type ColdStartPhase = (typeof COLD_START_PHASES)[number];

export interface ColdStartRun {
  /** 各阶段耗时（ms，相对启动起点的累计值），按 COLD_START_PHASES 顺序。 */
  phaseTimestampsMs: Partial<Record<ColdStartPhase, number>>;
  /** 冷启动到总览可交互总耗时（ms）。 */
  interactiveMs: number;
}

/** 记录单次冷启动各阶段打点；重复打点取首次。 */
export function createColdStartRecorder(now: () => number = () => performance.now()): {
  begin: () => number;
  mark: (phase: ColdStartPhase) => number;
  finish: () => ColdStartRun;
} {
  let origin = now();
  const marks: Partial<Record<ColdStartPhase, number>> = {};
  return {
    begin() {
      origin = now();
      for (const key of COLD_START_PHASES) delete marks[key];
      return origin;
    },
    mark(phase) {
      const elapsed = Math.max(0, now() - origin);
      if (marks[phase] === undefined) marks[phase] = Number(elapsed.toFixed(2));
      return marks[phase] as number;
    },
    finish() {
      const interactiveMs = marks.overviewInteractive ?? Math.max(0, now() - origin);
      return { phaseTimestampsMs: { ...marks }, interactiveMs: Number(interactiveMs.toFixed(2)) };
    },
  };
}

export interface ColdStartVerdict {
  runs: number;
  sufficientSamples: boolean;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  p95Passed: boolean;
  maxPassed: boolean;
  passed: boolean;
}

/** NFR-PCM-03 判定：≥ 30 次且 P95 ≤ 2.0 s（同时对齐基线 max ≤ 3000 ms 硬上限）。 */
export function evaluateColdStart(runs: readonly ColdStartRun[], budget: Budget = COLD_START_BUDGET): ColdStartVerdict {
  const samples = runs.map((run) => run.interactiveMs);
  const sufficientSamples = samples.length >= COLD_START_MIN_RUNS;
  if (samples.length === 0) {
    return { runs: 0, sufficientSamples: false, p50Ms: 0, p95Ms: 0, maxMs: 0, p95Passed: false, maxPassed: false, passed: false };
  }
  const p50Ms = percentile(samples, 0.5);
  const p95Ms = percentile(samples, 0.95);
  const maxMs = Math.max(...samples);
  const p95Passed = p95Ms <= budget.p95;
  const maxPassed = maxMs <= budget.max;
  return { runs: samples.length, sufficientSamples, p50Ms, p95Ms, maxMs, p95Passed, maxPassed, passed: sufficientSamples && p95Passed && maxPassed };
}

export interface ColdStartBreakdownRow {
  phase: ColdStartPhase;
  cumulativeMs: number;
  deltaMs: number;
}

/** 把一次冷启动的累计打点拆成各阶段增量，便于定位慢在哪一段。 */
export function breakdownColdStart(run: ColdStartRun): ColdStartBreakdownRow[] {
  const rows: ColdStartBreakdownRow[] = [];
  let previous = 0;
  for (const phase of COLD_START_PHASES) {
    const cumulativeMs = run.phaseTimestampsMs[phase];
    if (cumulativeMs === undefined) continue;
    rows.push({ phase, cumulativeMs, deltaMs: Math.max(0, cumulativeMs - previous) });
    previous = cumulativeMs;
  }
  return rows;
}

/** 找出最慢的一次运行（用于报告超预算样本）。 */
export function slowestColdStartRun(runs: readonly ColdStartRun[]): { index: number; interactiveMs: number } | null {
  if (runs.length === 0) return null;
  let index = 0;
  for (let i = 1; i < runs.length; i += 1) {
    if (runs[i].interactiveMs > runs[index].interactiveMs) index = i;
  }
  return { index, interactiveMs: runs[index].interactiveMs };
}