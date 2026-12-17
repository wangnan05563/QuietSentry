/**
 * 24 h 运行稳定性判定器（PRD v1.2 §11.1 NFR-PCM-05）。
 *
 * 验收口径：24 h 长稳，内存增长 ≤ 50 MB，0 崩溃，0 连接泄漏；隔离环境 + 模拟设备。
 * 本模块只做「对采样序列的判定」，不负责采集；采集侧由 `tools/verify/monitor-soak-24h.mjs`
 * 与真实端到端长稳压测脚本输出同结构的 `SoakSample[]`。
 */

/** 24 h。 */
export const SOAK_DURATION_MS = 24 * 60 * 60 * 1000;
/** 内存增长上限（MB）。 */
export const SOAK_MEMORY_GROWTH_LIMIT_MB = 50;
/** 崩溃次数上限。 */
export const SOAK_CRASH_LIMIT = 0;
/** 连接泄漏上限（结束时未关闭的连接数）。 */
export const SOAK_CONNECTION_LEAK_LIMIT = 0;

export interface SoakSample {
  /** 相对起点的毫秒偏移。 */
  t: number;
  /** 当前工作集 / 堆内存（MB）。 */
  memoryMb: number;
  /** 当前未关闭的连接数。 */
  openConnections: number;
  /** 截至该样本累计崩溃/未捕获异常次数。 */
  crashes: number;
}

export interface SoakChecks {
  duration: boolean;
  memoryGrowth: boolean;
  crashes: boolean;
  connections: boolean;
}

export interface SoakVerdict {
  durationMs: number;
  /** 前 5 个样本均值（基线）。 */
  baselineMemoryMb: number;
  /** 后 5 个样本均值（终点）。 */
  endMemoryMb: number;
  /** 结束后 − 基线（负增长按 0 计）。 */
  memoryGrowthMb: number;
  /** 全周期峰值相对基线的增量。 */
  peakGrowthMb: number;
  crashes: number;
  /** 结束时未关闭连接数（末样本 openConnections）。 */
  finalOpenConnections: number;
  /** 末样本与首样本未关闭连接数之差（>0 即为泄漏）。 */
  leakedConnections: number;
  checks: SoakChecks;
  passed: boolean;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 对一段 24 h 采样序列做判定；空序列直接判不通过。 */
export function evaluateSoak(samples: SoakSample[]): SoakVerdict {
  if (samples.length === 0) {
    return {
      durationMs: 0,
      baselineMemoryMb: 0,
      endMemoryMb: 0,
      memoryGrowthMb: 0,
      peakGrowthMb: 0,
      crashes: 0,
      finalOpenConnections: 0,
      leakedConnections: 0,
      checks: { duration: false, memoryGrowth: false, crashes: false, connections: false },
      passed: false,
    };
  }

  const sorted = [...samples].sort((left, right) => left.t - right.t);
  const head = sorted.slice(0, Math.min(5, sorted.length));
  const tail = sorted.slice(-Math.min(5, sorted.length));
  const baselineMemoryMb = mean(head.map((sample) => sample.memoryMb));
  const endMemoryMb = mean(tail.map((sample) => sample.memoryMb));
  const memoryGrowthMb = Math.max(0, endMemoryMb - baselineMemoryMb);
  const peakGrowthMb = Math.max(0, ...sorted.map((sample) => sample.memoryMb - baselineMemoryMb));
  const crashes = sorted[sorted.length - 1].crashes;
  const finalOpenConnections = sorted[sorted.length - 1].openConnections;
  const leakedConnections = Math.max(0, finalOpenConnections - sorted[0].openConnections);
  const durationMs = sorted[sorted.length - 1].t - sorted[0].t;

  const checks: SoakChecks = {
    duration: durationMs >= SOAK_DURATION_MS,
    memoryGrowth: memoryGrowthMb <= SOAK_MEMORY_GROWTH_LIMIT_MB && peakGrowthMb <= SOAK_MEMORY_GROWTH_LIMIT_MB,
    crashes: crashes <= SOAK_CRASH_LIMIT,
    // 泄漏口径：结束时未关闭连接数不得超过起始基线（基线通常为 0，常驻观看连接不计泄漏）。
    connections: leakedConnections <= SOAK_CONNECTION_LEAK_LIMIT,
  };

  return {
    durationMs,
    baselineMemoryMb,
    endMemoryMb,
    memoryGrowthMb,
    peakGrowthMb,
    crashes,
    finalOpenConnections,
    leakedConnections,
    checks,
    passed: checks.duration && checks.memoryGrowth && checks.crashes && checks.connections,
  };
}