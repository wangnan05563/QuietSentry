import { describe, expect, it } from "vitest";
import {
  SOAK_DURATION_MS,
  SOAK_MEMORY_GROWTH_LIMIT_MB,
  evaluateSoak,
  type SoakSample,
} from "./soakVerifier";

function buildSamples(options: {
  hours: number;
  startMemoryMb: number;
  endMemoryMb: number;
  openConnections?: number;
  finalConnections?: number;
  crashes?: number;
  stepMs?: number;
}): SoakSample[] {
  const stepMs = options.stepMs ?? 60_000;
  const total = Math.max(2, Math.round((options.hours * 60 * 60 * 1000) / stepMs) + 1);
  const samples: SoakSample[] = [];
  for (let i = 0; i < total; i += 1) {
    const ratio = i / (total - 1);
    samples.push({
      t: i * stepMs,
      memoryMb: options.startMemoryMb + (options.endMemoryMb - options.startMemoryMb) * ratio,
      openConnections: i === total - 1 ? (options.finalConnections ?? options.openConnections ?? 0) : (options.openConnections ?? 0),
      crashes: options.crashes ?? 0,
    });
  }
  return samples;
}

describe("soakVerifier 24h 长稳判定（NFR-PCM-05）", () => {
  it("24h 采样、内存增长 ≤ 50MB、0 崩溃、0 连接泄漏 → 通过", () => {
    const samples = buildSamples({ hours: 24, startMemoryMb: 180, endMemoryMb: 205, openConnections: 2, finalConnections: 2 });
    const verdict = evaluateSoak(samples);
    expect(verdict.durationMs).toBeGreaterThanOrEqual(SOAK_DURATION_MS);
    expect(verdict.memoryGrowthMb).toBeLessThanOrEqual(SOAK_MEMORY_GROWTH_LIMIT_MB);
    expect(verdict.crashes).toBe(0);
    expect(verdict.leakedConnections).toBe(0);
    expect(verdict.passed).toBe(true);
    expect(verdict.checks).toEqual({ duration: true, memoryGrowth: true, crashes: true, connections: true });
  });

  it("内存增长超过 50MB → 判不通过", () => {
    const samples = buildSamples({ hours: 24, startMemoryMb: 180, endMemoryMb: 240 });
    const verdict = evaluateSoak(samples);
    expect(verdict.memoryGrowthMb).toBeGreaterThan(50);
    expect(verdict.memoryGrowthMb).toBeLessThan(61);
    expect(verdict.checks.memoryGrowth).toBe(false);
    expect(verdict.passed).toBe(false);
  });

  it("中途出现崩溃或连接未回收 → 判不通过", () => {
    const crashed = evaluateSoak(buildSamples({ hours: 24, startMemoryMb: 180, endMemoryMb: 190, crashes: 1 }));
    expect(crashed.checks.crashes).toBe(false);
    expect(crashed.passed).toBe(false);

    const leaked = evaluateSoak(buildSamples({ hours: 24, startMemoryMb: 180, endMemoryMb: 190, openConnections: 0, finalConnections: 3 }));
    expect(leaked.leakedConnections).toBe(3);
    expect(leaked.checks.connections).toBe(false);
    expect(leaked.passed).toBe(false);
  });

  it("观测时长不足 24h 或空序列 → 判不通过", () => {
    const short = evaluateSoak(buildSamples({ hours: 12, startMemoryMb: 180, endMemoryMb: 185 }));
    expect(short.checks.duration).toBe(false);
    expect(short.passed).toBe(false);
    expect(evaluateSoak([]).passed).toBe(false);
  });
});