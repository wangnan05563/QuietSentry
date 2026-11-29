export interface MetricSummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
  pass: boolean;
}

export interface Budget {
  p95: number;
  max: number;
}

export const STARTUP_BUDGET: Budget = { p95: 2000, max: 3000 };
export const FEEDBACK_BUDGET: Budget = { p95: 100, max: 300 };
export const EVENT_BUDGET: Budget = { p95: 2000, max: 3000 };

const bootStartedAt = typeof performance !== "undefined" ? performance.now() : 0;
let interactiveAt: number | null = null;
const feedbackSamples: number[] = [];
const eventSamples: number[] = [];

export function percentile(values: number[], ratio: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index];
}

export function summarize(values: number[], budget: Budget): MetricSummary {
  if (!values.length) {
    return { count: 0, p50: 0, p95: 0, max: 0, pass: false };
  }
  const p50 = percentile(values, 0.5);
  const p95 = percentile(values, 0.95);
  const max = Math.max(...values);
  return { count: values.length, p50, p95, max, pass: p95 <= budget.p95 && max <= budget.max };
}

export function markBootInteractive(): number {
  if (interactiveAt === null) {
    interactiveAt = (typeof performance !== "undefined" ? performance.now() : 0) - bootStartedAt;
  }
  return interactiveAt;
}

export function bootInteractiveMs(): number | null {
  return interactiveAt;
}

export function beginFeedback(): number {
  return typeof performance !== "undefined" ? performance.now() : 0;
}

export function endFeedback(startedAt: number): number {
  const elapsed = (typeof performance !== "undefined" ? performance.now() : startedAt) - startedAt;
  feedbackSamples.push(elapsed);
  return elapsed;
}

export function feedbackSummary(): MetricSummary {
  return summarize(feedbackSamples, FEEDBACK_BUDGET);
}

export function resetFeedbackSamples(): void {
  feedbackSamples.length = 0;
}

export function beginEventIngest(receivedAt = beginFeedback()): number {
  // 兼容两种时钟：内部默认是 performance.now()，外部注入常带 Date.now() 绝对时间。
  // 直接混用会让 endEventIngest 得到一个巨大的负值，必须归一化到同一时间轴。
  if (receivedAt > 1e12) {
    return Math.max(0, performance.now() - (Date.now() - receivedAt));
  }
  return receivedAt;
}

export function endEventIngest(receivedAt: number): number {
  const elapsed = (typeof performance !== "undefined" ? performance.now() : receivedAt) - receivedAt;
  eventSamples.push(elapsed);
  return elapsed;
}

export function eventSummary(): MetricSummary {
  return summarize(eventSamples, EVENT_BUDGET);
}

export function resetEventSamples(): void {
  eventSamples.length = 0;
}

export interface PerformanceReport {
  generatedAt: string;
  startupMs: number | null;
  startup: MetricSummary | null;
  feedback: MetricSummary;
  event: MetricSummary;
  budgets: {
    startup: Budget;
    feedback: Budget;
    event: Budget;
  };
  pass: boolean;
  note: string;
}

const EMPTY_STARTUP: MetricSummary = { count: 0, p50: 0, p95: 0, max: 0, pass: false };

export function buildPerformanceReport(): PerformanceReport {
  const startupMs = bootInteractiveMs();
  const startup = interactiveAt === null ? null : summarize([interactiveAt], STARTUP_BUDGET);
  const feedback = feedbackSummary();
  const event = eventSummary();
  return {
    generatedAt: new Date().toISOString(),
    startupMs,
    startup,
    feedback,
    event,
    budgets: {
      startup: STARTUP_BUDGET,
      feedback: FEEDBACK_BUDGET,
      event: EVENT_BUDGET,
    },
    pass: Boolean(startup?.pass) && feedback.pass && event.pass,
    note: "启动仅采样本进程首个可交互帧；交互反馈为 pointerdown 到下一绘制帧；事件为本地注入到列表可见，不含设备到 Console 的网络段。",
  };
}

export function emptySummary(): MetricSummary {
  return { ...EMPTY_STARTUP };
}

export function resetPerformanceSamples(): void {
  interactiveAt = null;
  resetFeedbackSamples();
  resetEventSamples();
}

export function installPerformanceBridge(target: Window = window): void {
  target.__QUIETSENTRY_PERF__ = {
    report: buildPerformanceReport,
    reset: resetPerformanceSamples,
  };
}

declare global {
  interface Window {
    __QUIETSENTRY_PERF__?: {
      report: () => PerformanceReport;
      reset: () => void;
    };
  }
}
