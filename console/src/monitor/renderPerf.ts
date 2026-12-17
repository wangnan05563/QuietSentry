/**
 * 监控工作台渲染性能口径（PRD v1.2 §11.1 NFR-PCM-06 / NFR-PCM-07、§10 实时曲线）。
 *
 * - NFR-PCM-06：5000 条日志筛选 ≤ 200 ms；列表滚动 ≥ 55 fps；日志列表虚拟滚动（行高 44 px）。
 * - NFR-PCM-07：图表重绘单帧 ≤ 8 ms；Canvas 2D；60 s 窗口保留 30–1800 点。
 */

import { percentile } from "./remoteViewing";

export const LIST_ROW_HEIGHT_PX = 44;
export const LIST_FILTER_BUDGET_MS = 200;
export const LIST_MIN_SCROLL_FPS = 55;
export const DEFAULT_VIRTUAL_OVERSCAN = 4;

export const CHART_FRAME_BUDGET_MS = 8;
export const CHART_WINDOW_60S_MIN_POINTS = 30;
export const CHART_WINDOW_60S_MAX_POINTS = 1800;
export const CHART_HEIGHT_PX = 220;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogRecord {
  id: string;
  ts: number;
  level: LogLevel;
  device: string;
  category: string;
  message: string;
}

export interface LogFilter {
  levels?: LogLevel[];
  device?: string;
  category?: string;
  keyword?: string;
}

/** 单次线性扫描完成级别/设备/类别/关键词筛选；空筛选直接返回原数组引用，不做拷贝。 */
export function filterLogs(records: readonly LogRecord[], filter: LogFilter, maxRows = Number.POSITIVE_INFINITY): LogRecord[] {
  const levels = filter.levels && filter.levels.length > 0 ? new Set(filter.levels) : null;
  const keyword = filter.keyword ? filter.keyword.trim().toLowerCase() : "";
  const device = filter.device ?? "";
  const category = filter.category ?? "";
  if (!levels && !keyword && !device && !category) return records.slice(0, maxRows);

  const out: LogRecord[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const row = records[i];
    if (levels && !levels.has(row.level)) continue;
    if (device && row.device !== device) continue;
    if (category && row.category !== category) continue;
    if (keyword && !row.message.toLowerCase().includes(keyword)) continue;
    out.push(row);
    if (out.length >= maxRows) break;
  }
  return out;
}

export interface VirtualWindow {
  startIndex: number;
  /** 含端点的渲染区间上界（不含），已钳制到 itemCount。 */
  endIndex: number;
  /** 渲染窗口顶部在滚动内容中的像素偏移。 */
  offsetTop: number;
  totalHeight: number;
  /** 实际渲染行数（用于断言 O(viewport/rowHeight)，而非全量 5000 行）。 */
  renderedCount: number;
}

/** 固定行高虚拟滚动：只计算可视区 + 上下 overscan 的行索引。 */
export function computeVirtualWindow(input: {
  scrollTop: number;
  viewportHeight: number;
  itemCount: number;
  rowHeight?: number;
  overscan?: number;
}): VirtualWindow {
  const rowHeight = input.rowHeight ?? LIST_ROW_HEIGHT_PX;
  const overscan = input.overscan ?? DEFAULT_VIRTUAL_OVERSCAN;
  const totalHeight = input.itemCount * rowHeight;
  if (input.itemCount <= 0 || input.viewportHeight <= 0) {
    return { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight, renderedCount: 0 };
  }
  const maxScroll = Math.max(0, totalHeight - input.viewportHeight);
  const scrollTop = Math.min(Math.max(0, input.scrollTop), maxScroll);
  const firstVisible = Math.floor(scrollTop / rowHeight);
  const visibleCount = Math.ceil(input.viewportHeight / rowHeight);
  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(input.itemCount, firstVisible + visibleCount + overscan);
  return {
    startIndex,
    endIndex,
    offsetTop: startIndex * rowHeight,
    totalHeight,
    renderedCount: Math.max(0, endIndex - startIndex),
  };
}

/** 由连续滚动帧时间戳（ms）计算平均帧率。 */
export function computeScrollFps(frameTimestampsMs: readonly number[]): number {
  if (frameTimestampsMs.length < 2) return 0;
  const span = frameTimestampsMs[frameTimestampsMs.length - 1] - frameTimestampsMs[0];
  if (span <= 0) return 0;
  return ((frameTimestampsMs.length - 1) * 1000) / span;
}

export interface ListPerformanceVerdict {
  filterMs: number;
  filterPassed: boolean;
  fps: number;
  scrollPassed: boolean;
  renderedCount: number;
  virtualized: boolean;
  passed: boolean;
}

export function evaluateListPerformance(sample: {
  filterMs: number;
  frameTimestampsMs: readonly number[];
  totalRows: number;
  renderedCount: number;
}): ListPerformanceVerdict {
  const filterPassed = sample.filterMs <= LIST_FILTER_BUDGET_MS;
  const fps = computeScrollFps(sample.frameTimestampsMs);
  const scrollPassed = fps >= LIST_MIN_SCROLL_FPS;
  // 虚拟滚动判据：渲染行数不超过「可视区 + overscan」量级，且显著小于总行数（> 100 行时）。
  const virtualized = sample.totalRows <= 100 ? sample.renderedCount <= sample.totalRows : sample.renderedCount < sample.totalRows / 5;
  return {
    filterMs: sample.filterMs,
    filterPassed,
    fps,
    scrollPassed,
    renderedCount: sample.renderedCount,
    virtualized,
    passed: filterPassed && scrollPassed && virtualized,
  };
}

export interface ChartPoint {
  /** 相对窗口起点或绝对时间（ms）。 */
  t: number;
  value: number;
}

export interface ChartGeometry {
  width: number;
  height: number;
  yMax: number;
  /** 折线顶点（CSS 像素坐标）。 */
  vertices: Array<{ x: number; y: number }>;
  gridLinesY: number[];
  warnBand: { y: number; height: number } | null;
  dangerBand: { y: number; height: number } | null;
}

/**
 * 把时间序列投影为 Canvas 2D 几何（CSS 像素）：横轴最近 windowSeconds 秒，纵轴 [0, 1.25×最大值]，
 * 阈值色带 warn 150 ms、danger 400 ms（PCM-FR-03）。
 */
export function buildChartGeometry(
  points: readonly ChartPoint[],
  options: { width: number; height?: number; windowSeconds?: number; now?: number; warnThreshold?: number; dangerThreshold?: number } = { width: 640 },
): ChartGeometry {
  const width = options.width;
  const height = options.height ?? CHART_HEIGHT_PX;
  const windowSeconds = options.windowSeconds ?? 60;
  const windowMs = windowSeconds * 1000;
  const now = options.now ?? (points.length > 0 ? points[points.length - 1].t : 0);
  const windowStart = now - windowMs;
  const warn = options.warnThreshold ?? 150;
  const danger = options.dangerThreshold ?? 400;

  const inWindow = points.filter((p) => p.t >= windowStart && p.t <= now);
  let maxValue = 0;
  for (const p of inWindow) if (p.value > maxValue) maxValue = p.value;
  const yMax = Math.max(1, maxValue * 1.25);

  const toY = (value: number) => height - (Math.min(value, yMax) / yMax) * height;
  const vertices = inWindow.map((p) => ({
    x: ((p.t - windowStart) / windowMs) * width,
    y: toY(p.value),
  }));
  const gridLinesY = [0.25, 0.5, 0.75].map((ratio) => height * ratio);
  const band = (threshold: number) => {
    if (threshold >= yMax) return null;
    const top = toY(yMax); // 0
    return { y: toY(threshold), height: top + height - toY(threshold) };
  };
  return { width, height, yMax, vertices, gridLinesY, warnBand: band(warn), dangerBand: band(danger) };
}

/** 最小 Canvas 2D 上下文子集（便于在无 DOM 环境用假上下文断言绘制调用）。 */
export interface Chart2DContext {
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
  font: string;
}

/** 绘制实时曲线：按 devicePixelRatio 缩放、网格线、阈值色带、折线。返回本帧 draw call 次数。 */
export function drawTelemetryChart(
  ctx: Chart2DContext,
  geometry: ChartGeometry,
  options: { dpr?: number; strokeColor?: string; currentValue?: number } = {},
): number {
  const dpr = Math.max(1, options.dpr ?? 1);
  let calls = 0;
  ctx.save();
  calls += 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  calls += 1;
  ctx.clearRect(0, 0, geometry.width, geometry.height);
  calls += 1;

  ctx.strokeStyle = "--line";
  ctx.lineWidth = 1;
  ctx.beginPath();
  calls += 1;
  for (const y of geometry.gridLinesY) {
    ctx.moveTo(0, y);
    ctx.lineTo(geometry.width, y);
    calls += 1;
  }
  ctx.stroke();
  calls += 1;

  if (geometry.dangerBand) {
    ctx.fillStyle = "rgba(239,68,68,0.12)";
    ctx.fillRect(0, geometry.dangerBand.y, geometry.width, geometry.dangerBand.height);
    calls += 1;
  }
  if (geometry.warnBand) {
    ctx.fillStyle = "rgba(245,158,11,0.12)";
    ctx.fillRect(0, geometry.warnBand.y, geometry.width, geometry.warnBand.height);
    calls += 1;
  }

  if (geometry.vertices.length > 0) {
    ctx.strokeStyle = options.strokeColor ?? "--accent";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    calls += 1;
    ctx.moveTo(geometry.vertices[0].x, geometry.vertices[0].y);
    calls += 1;
    for (let i = 1; i < geometry.vertices.length; i += 1) {
      ctx.lineTo(geometry.vertices[i].x, geometry.vertices[i].y);
      calls += 1;
    }
    ctx.stroke();
    calls += 1;
  }

  if (options.currentValue !== undefined) {
    ctx.fillStyle = "--text";
    ctx.font = "20px ui-monospace, tabular-nums";
    ctx.fillText(`${Math.round(options.currentValue)} ms`, geometry.width - 8, 24);
    calls += 1;
  }
  ctx.restore();
  calls += 1;
  return calls;
}

export interface ChartRedrawVerdict {
  frameMsP95: number;
  frameMsMax: number;
  framePassed: boolean;
  pointCount: number;
  pointsInRange: boolean;
  rendererPassed: boolean;
  passed: boolean;
}

/** NFR-PCM-07：单帧 ≤ 8 ms、Canvas 2D、60 s 窗口 30–1800 点。 */
export function evaluateChartRedraw(sample: {
  frameDurationsMs: readonly number[];
  pointCount: number;
  renderer: "canvas2d" | "canvas-webgl" | "svg" | "dom";
  windowSeconds?: number;
}): ChartRedrawVerdict {
  const frameMsP95 = percentile([...sample.frameDurationsMs], 0.95);
  const frameMsMax = sample.frameDurationsMs.length > 0 ? Math.max(...sample.frameDurationsMs) : 0;
  const framePassed = sample.frameDurationsMs.length > 0 && frameMsP95 <= CHART_FRAME_BUDGET_MS && frameMsMax <= CHART_FRAME_BUDGET_MS;
  const windowSeconds = sample.windowSeconds ?? 60;
  const pointsInRange =
    windowSeconds === 60
      ? sample.pointCount >= CHART_WINDOW_60S_MIN_POINTS && sample.pointCount <= CHART_WINDOW_60S_MAX_POINTS
      : sample.pointCount >= 0;
  const rendererPassed = sample.renderer === "canvas2d";
  return {
    frameMsP95,
    frameMsMax,
    framePassed,
    pointCount: sample.pointCount,
    pointsInRange,
    rendererPassed,
    passed: framePassed && pointsInRange && rendererPassed,
  };
}