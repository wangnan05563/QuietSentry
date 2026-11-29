export const MIN_CACHE_QUOTA_GB = 1;
export const MAX_CACHE_QUOTA_GB = 50;
export const DEFAULT_CACHE_QUOTA_GB = 10;

export interface CacheQuotaStatus {
  percent: number;
  remainingGb: number;
  full: boolean;
  protectedOverflowGb: number;
  clearableGb: number;
  canCache: boolean;
  canClearOrdinary: boolean;
  message: string;
}

export function normalizeQuota(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CACHE_QUOTA_GB;
  return Math.min(MAX_CACHE_QUOTA_GB, Math.max(MIN_CACHE_QUOTA_GB, Math.round(value)));
}

export function evaluateCacheQuota(usedGb: number, quotaGb: number, protectedGb = 0): CacheQuotaStatus {
  const quota = normalizeQuota(quotaGb);
  const used = Math.max(0, usedGb);
  const protectedBytes = Math.max(0, Math.min(used, protectedGb));
  const remaining = Math.max(0, quota - used);
  const overflow = Math.max(0, protectedBytes - quota);
  const full = used >= quota || overflow > 0;
  const clearable = Math.max(0, used - protectedBytes);
  const percent = Math.min(100, Math.round((used / quota) * 100));
  return {
    percent,
    remainingGb: Math.round(remaining * 10) / 10,
    full,
    protectedOverflowGb: Math.round(overflow * 10) / 10,
    clearableGb: Math.round(clearable * 10) / 10,
    canCache: !full,
    canClearOrdinary: clearable > 0,
    message: overflow > 0
      ? `受保护数据 ${protectedBytes.toFixed(1)} GB 已超过配额 ${quota} GB，停止新缓存，不删除锁定/24 小时数据。`
      : full
        ? "缓存已满：停止新缓存并告警，不静默删除受保护数据。"
        : `剩余 ${remaining.toFixed(1)} GB；锁定事件与最近 24 小时优先保留。`,
  };
}
