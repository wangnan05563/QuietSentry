import { beforeEach, describe, expect, it } from "vitest";
import {
  buildPerformanceReport,
  EVENT_BUDGET,
  FEEDBACK_BUDGET,
  beginFeedback,
  beginEventIngest,
  endEventIngest,
  endFeedback,
  eventSummary,
  feedbackSummary,
  percentile,
  resetFeedbackSamples,
  resetEventSamples,
  STARTUP_BUDGET,
  summarize,
} from "./performanceMetrics";

describe("performance metrics", () => {
  beforeEach(() => {
    resetFeedbackSamples();
    resetEventSamples();
  });

  it("P95 使用最近秩而非最大值", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
  });

  it("冷启动预算 2s/P95、3s 最大", () => {
    const summary = summarize([1500, 1600, 1700, 1800, 1900], STARTUP_BUDGET);
    expect(summary.p95).toBe(1900);
    expect(summary.pass).toBe(true);
    expect(summarize([2000, 3200], STARTUP_BUDGET).pass).toBe(false);
  });

  it("交互反馈预算 100ms/P95", () => {
    for (const value of [10, 20, 30, 40, 50]) {
      const start = beginFeedback();
      endFeedback(start - value / 1000);
    }
    expect(feedbackSummary().pass).toBe(true);
  });

  it("空样本不通过预算", () => {
    const summary = summarize([], FEEDBACK_BUDGET);
    expect(summary.count).toBe(0);
    expect(summary.pass).toBe(false);
  });

  it("事件可见性与启动/反馈一起出报告", () => {
    for (const value of [1200, 1500, 1800]) {
      endEventIngest(beginEventIngest() - value / 1000);
    }
    expect(eventSummary().pass).toBe(true);
    expect(EVENT_BUDGET.p95).toBe(2000);

    const report = buildPerformanceReport();
    expect(report.event.count).toBe(3);
    expect(report.feedback.pass).toBe(false);
    expect(report.pass).toBe(false);
    expect(report.note).toContain("不含设备到 Console");
  });

  it("外部 epoch 时间戳归一化到性能时钟，不产生负延迟", () => {
    const startedAt = beginEventIngest(Date.now());
    const elapsed = endEventIngest(startedAt);
    expect(elapsed).toBeGreaterThanOrEqual(0);
    expect(elapsed).toBeLessThan(1000);
    expect(eventSummary().max).toBeLessThan(1000);
  });
});
