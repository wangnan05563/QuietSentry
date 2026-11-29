import { describe, expect, it } from "vitest";
import { evaluateCacheQuota, normalizeQuota } from "./cacheQuota";

describe("T06724 缓存配额", () => {
  it("默认 10 GB，配额限制在 1–50 GB", () => {
    expect(normalizeQuota(0)).toBe(1);
    expect(normalizeQuota(64)).toBe(50);
    expect(normalizeQuota(Number.NaN)).toBe(10);
  });

  it("未满时允许缓存并给出剩余空间", () => {
    const status = evaluateCacheQuota(2.4, 10, 1.2);
    expect(status.full).toBe(false);
    expect(status.canCache).toBe(true);
    expect(status.remainingGb).toBe(7.6);
    expect(status.clearableGb).toBe(1.2);
  });

  it("受保护数据超配额时停止缓存且不清除普通缓存", () => {
    const status = evaluateCacheQuota(12, 10, 11);
    expect(status.full).toBe(true);
    expect(status.canCache).toBe(false);
    expect(status.protectedOverflowGb).toBe(1);
    expect(status.canClearOrdinary).toBe(true);
    expect(status.clearableGb).toBe(1);
  });

  it("占用达到配额即视为已满", () => {
    const status = evaluateCacheQuota(10, 10, 2);
    expect(status.full).toBe(true);
    expect(status.percent).toBe(100);
    expect(status.message).toContain("缓存已满");
  });
});
