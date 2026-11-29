export interface ResourceSample {
  cpuPercent: number;
  workingSetMb: number;
  streamCount: number;
}

export interface ResourceVerdict {
  level: "ok" | "warn" | "degraded";
  actions: string[];
  message: string;
}

export const RESOURCE_LIMITS = {
  maxStreams: 4,
  avgCpuPercent: 15,
  maxWorkingSetMb: 600,
  stallP95Ms: 1500,
  stallMaxMs: 3000,
} as const;

export function evaluateResources(sample: ResourceSample): ResourceVerdict {
  const actions: string[] = [];
  if (sample.streamCount > RESOURCE_LIMITS.maxStreams) {
    actions.push("拒绝第 5 路：最多四路同屏");
  }
  if (sample.cpuPercent > RESOURCE_LIMITS.avgCpuPercent) {
    actions.push("降低预览帧率并优先保留主码流");
  }
  if (sample.workingSetMb > RESOURCE_LIMITS.maxWorkingSetMb) {
    actions.push("释放非锁定缓存帧，工作集回到 600 MB 以下");
  }
  if (!actions.length) {
    return { level: "ok", actions: [], message: "四路资源在预算内。" };
  }
  return {
    level: sample.streamCount > RESOURCE_LIMITS.maxStreams ? "degraded" : "warn",
    actions,
    message: `资源超预算（CPU ${sample.cpuPercent.toFixed(1)}%，内存 ${sample.workingSetMb.toFixed(1)} MB）：${actions.join("；")}。`,
  };
}

export function evaluateStability(durations: number[]): { pass: boolean; p95: number; max: number; message: string } {
  if (!durations.length) return { pass: false, p95: 0, max: 0, message: "无直播样本。" };
  const sorted = [...durations].sort((left, right) => left - right);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  const max = sorted[sorted.length - 1];
  const pass = p95 <= RESOURCE_LIMITS.stallP95Ms && max <= RESOURCE_LIMITS.stallMaxMs;
  return {
    pass,
    p95,
    max,
    message: pass
      ? `直播延迟 P95 ${p95} ms，最大 ${max} ms，在预算内。`
      : `直播延迟超预算：P95 ${p95} ms，最大 ${max} ms；应降级或重连。`,
  };
}
