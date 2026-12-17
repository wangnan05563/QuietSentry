import { describe, expect, it } from "vitest";
import {
  CHART_WINDOW_60S_MAX_POINTS,
  CHART_WINDOW_60S_MIN_POINTS,
  LIST_FILTER_BUDGET_MS,
  LIST_MIN_SCROLL_FPS,
  LIST_ROW_HEIGHT_PX,
  buildChartGeometry,
  computeScrollFps,
  computeVirtualWindow,
  drawTelemetryChart,
  evaluateChartRedraw,
  evaluateListPerformance,
  filterLogs,
  type Chart2DContext,
  type LogRecord,
} from "./renderPerf";

function buildLogs(count: number): LogRecord[] {
  const levels: LogRecord["level"][] = ["debug", "info", "warn", "error"];
  const devices = ["本机 · PC 摄像头", "node-a", "node-b", "node-c"];
  return Array.from({ length: count }, (_, i) => ({
    id: `log-${i}`,
    ts: 1_700_000_000_000 + i * 100,
    level: levels[i % levels.length],
    device: devices[(i + Math.floor(i / 4)) % devices.length],
    category: i % 5 === 0 ? "CAMERA" : "MONITOR",
    message: i % 7 === 0 ? `Frame dropped seq=${i}` : `probe ok rtt=${i % 300}ms`,
  }));
}

function fakeCtx(): Chart2DContext & { calls: string[]; lineToCount: number; transforms: number[][] } {
  const calls: string[] = [];
  const transforms: number[][] = [];
  return {
    calls,
    transforms,
    lineToCount: 0,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    font: "",
    save() { calls.push("save"); },
    restore() { calls.push("restore"); },
    setTransform(a, b, c, d, e, f) { calls.push("setTransform"); transforms.push([a, b, c, d, e, f]); },
    clearRect() { calls.push("clearRect"); },
    beginPath() { calls.push("beginPath"); },
    moveTo() { calls.push("moveTo"); },
    lineTo() { calls.push("lineTo"); this.lineToCount += 1; },
    stroke() { calls.push("stroke"); },
    fillRect() { calls.push("fillRect"); },
    fillText() { calls.push("fillText"); },
  };
}

describe("渲染性能口径：列表虚拟滚动与筛选（NFR-PCM-06）", () => {
  it("5000 条日志筛选 ≤ 200 ms，条件命中结果正确", () => {
    const logs = buildLogs(5000);
    const start = performance.now();
    const result = filterLogs(logs, { levels: ["warn", "error"], device: "本机 · PC 摄像头", category: "MONITOR" });
    const elapsed = performance.now() - start;
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((row) => (row.level === "warn" || row.level === "error") && row.device === "本机 · PC 摄像头" && row.category === "MONITOR")).toBe(true);
    expect(elapsed).toBeLessThanOrEqual(LIST_FILTER_BUDGET_MS);

    const keywordStart = performance.now();
    const keywordHits = filterLogs(logs, { keyword: "frame DROPPED" });
    const keywordMs = performance.now() - keywordStart;
    expect(keywordHits.length).toBe(715);
    expect(keywordMs).toBeLessThanOrEqual(LIST_FILTER_BUDGET_MS);

    // 空筛选返回拷贝，不原地修改
    expect(filterLogs(logs, {})).toHaveLength(5000);
    expect(filterLogs(logs, {}, 10)).toHaveLength(10);
  });

  it("固定行高虚拟滚动：5000 行只渲染可视区 + overscan 的行", () => {
    const win = computeVirtualWindow({ scrollTop: 44_000, viewportHeight: 800, itemCount: 5000 });
    expect(win.totalHeight).toBe(5000 * LIST_ROW_HEIGHT_PX);
    expect(win.startIndex).toBe(996);
    expect(win.endIndex).toBe(1023);
    expect(win.offsetTop).toBe(996 * LIST_ROW_HEIGHT_PX);
    expect(win.renderedCount).toBe(27);
    expect(win.renderedCount).toBeLessThan(5000 / 50);

    const verdict = evaluateListPerformance({
      filterMs: 12,
      frameTimestampsMs: Array.from({ length: 121 }, (_, i) => i * (1000 / 60)),
      totalRows: 5000,
      renderedCount: win.renderedCount,
    });
    expect(verdict.fps).toBeCloseTo(60, 0);
    expect(verdict.fps).toBeGreaterThanOrEqual(LIST_MIN_SCROLL_FPS);
    expect(verdict).toMatchObject({ filterPassed: true, scrollPassed: true, virtualized: true, passed: true });

    // 滚动越界钳制与空列表
    const clamped = computeVirtualWindow({ scrollTop: 9_999_999, viewportHeight: 800, itemCount: 5000 });
    expect(clamped.endIndex).toBe(5000);
    expect(clamped.startIndex).toBe(4977);
    expect(computeVirtualWindow({ scrollTop: 0, viewportHeight: 800, itemCount: 0 }).renderedCount).toBe(0);
  });

  it("滚动帧率低于 55 fps 或筛选超 200 ms 或未虚拟化 → 不通过", () => {
    const frames40 = Array.from({ length: 61 }, (_, i) => i * 25);
    expect(computeScrollFps(frames40)).toBeCloseTo(40, 0);
    const slow = evaluateListPerformance({ filterMs: 150, frameTimestampsMs: frames40, totalRows: 5000, renderedCount: 27 });
    expect(slow.scrollPassed).toBe(false);
    expect(slow.passed).toBe(false);

    const frames60 = Array.from({ length: 61 }, (_, i) => i * (1000 / 60));
    expect(evaluateListPerformance({ filterMs: 260, frameTimestampsMs: frames60, totalRows: 5000, renderedCount: 27 }).filterPassed).toBe(false);
    expect(evaluateListPerformance({ filterMs: 10, frameTimestampsMs: frames60, totalRows: 5000, renderedCount: 5000 }).virtualized).toBe(false);
  });
});

describe("渲染性能口径：Canvas 2D 图表重绘（NFR-PCM-07）", () => {
  it("60 s 窗口 600 点（10 Hz）：几何投影在容器内，yMax = 1.25×最大值", () => {
    const points = Array.from({ length: 600 }, (_, i) => ({ t: i * 100, value: 300 + (i % 50) }));
    const geometry = buildChartGeometry(points, { width: 640, height: 220, windowSeconds: 60, now: 599 * 100 });
    expect(geometry.vertices).toHaveLength(600);
    expect(geometry.yMax).toBeCloseTo(349 * 1.25, 5);
    expect(geometry.vertices.every((v) => v.x >= 0 && v.x <= 640 && v.y >= 0 && v.y <= 220)).toBe(true);
    expect(geometry.warnBand).not.toBeNull();
    expect(geometry.dangerBand).not.toBeNull();

    // 满 1800 点（30 Hz）仍在 30–1800 点区间内
    const fast = Array.from({ length: 1800 }, (_, i) => ({ t: i * (60_000 / 1800), value: 120 }));
    const fastGeometry = buildChartGeometry(fast, { width: 640, windowSeconds: 60, now: 59_966 });
    expect(fastGeometry.vertices.length).toBeLessThanOrEqual(CHART_WINDOW_60S_MAX_POINTS);
    expect(fastGeometry.vertices.length).toBeGreaterThanOrEqual(CHART_WINDOW_60S_MIN_POINTS);
  });

  it("drawTelemetryChart 按 DPR 缩放、清屏、绘制网格/阈值带/折线并返回 draw call 数", () => {
    const ctx = fakeCtx();
    const points = Array.from({ length: 120 }, (_, i) => ({ t: i * (60_000 / 120), value: 200 + (i % 30) * 10 }));
    const geometry = buildChartGeometry(points, { width: 640, height: 220, windowSeconds: 60, now: 59_000 });
    const calls = drawTelemetryChart(ctx, geometry, { dpr: 2, currentValue: 160 });

    expect(ctx.transforms[0]?.slice(0, 4)).toEqual([2, 0, 0, 2]);
    expect(ctx.calls.filter((c) => c === "clearRect")).toHaveLength(1);
    expect(ctx.calls.filter((c) => c === "fillRect")).toHaveLength(2);
    expect(ctx.calls.filter((c) => c === "fillText")).toHaveLength(1);
    expect(ctx.lineToCount).toBe(3 + (geometry.vertices.length - 1));
    expect(calls).toBeGreaterThan(10);
  });

  it("单帧 ≤ 8 ms、Canvas 2D、60 s 窗口 30–1800 点 → 通过；任一越界不通过", () => {
    const goodFrames = Array.from({ length: 60 }, (_, i) => 2 + (i % 4)); // 2–5 ms
    expect(evaluateChartRedraw({ frameDurationsMs: goodFrames, pointCount: 600, renderer: "canvas2d" })).toMatchObject({
      framePassed: true,
      pointsInRange: true,
      rendererPassed: true,
      passed: true,
    });

    const overBudget = [...goodFrames.slice(0, 59), 9.5];
    expect(evaluateChartRedraw({ frameDurationsMs: overBudget, pointCount: 600, renderer: "canvas2d" }).framePassed).toBe(false);
    expect(evaluateChartRedraw({ frameDurationsMs: goodFrames, pointCount: 12, renderer: "canvas2d" }).pointsInRange).toBe(false);
    expect(evaluateChartRedraw({ frameDurationsMs: goodFrames, pointCount: 1900, renderer: "canvas2d" }).pointsInRange).toBe(false);
    expect(evaluateChartRedraw({ frameDurationsMs: goodFrames, pointCount: 600, renderer: "svg" }).rendererPassed).toBe(false);
  });
});