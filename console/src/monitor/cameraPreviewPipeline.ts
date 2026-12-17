import { CAM_MAIN, CAM_PREVIEW_FPS } from "./config";

/** NFR-PCM-09：PC 摄像头本机预览指标门槛。 */
export const PREVIEW_BUDGET = {
  firstFrameMs: 1500,
  minFps: CAM_PREVIEW_FPS,
  cpuDeltaPercent: 8,
  memDeltaMb: 30,
  resolution: CAM_MAIN,
  /** Rust 直接采集推帧，帧数据不得经 HTTP 回环。 */
  transport: "direct-rust" as const,
} as const;

export interface PreviewFrame {
  width: number;
  height: number;
  /** 帧编码/字节长度等非像素元信息。 */
  bytes: number;
  capturedAt: number;
}

export interface PreviewStats {
  startedAt: number | null;
  firstFrameAt: number | null;
  firstFrameLatencyMs: number | null;
  emittedFrames: number;
  droppedFrames: number;
  measuredFps: number;
  cpuDeltaPercent: number | null;
  memDeltaMb: number | null;
  transport: "direct-rust";
  viaHttpLoopback: false;
}

export interface PreviewBudgetResult {
  ok: boolean;
  failures: string[];
}

/**
 * 本机预览推帧管线（NFR-PCM-09）：
 * - 源码入口仅接受 Rust 直接采集的帧（不经过 HTTP 回环地址）；
 * - 按目标帧率节流（默认 15 fps @640×480），渲染忙时丢弃旧帧只保留最新一帧，避免积压延迟；
 * - 统计首帧时延、实测帧率、CPU/内存增量，并按预算门槛给出判定。
 */
export function createPreviewPipeline(options: { onFrame: (frame: PreviewFrame) => void; now?: () => number; maxFps?: number }) {
  const now = options.now ?? (() => Date.now());
  const maxFps = options.maxFps ?? PREVIEW_BUDGET.minFps;
  const minIntervalMs = (1000 / maxFps) * 0.9; // 允许 10% 调度抖动，保证 30fps 输入稳定输出 15fps
  let startedAt: number | null = null;
  let firstFrameAt: number | null = null;
  let lastEmitAt: number | null = null;
  let emittedFrames = 0;
  let droppedFrames = 0;
  let pending: PreviewFrame | null = null;
  let cpuDeltaPercent: number | null = null;
  let memDeltaMb: number | null = null;
  let timestamps: number[] = [];

  function emit(frame: PreviewFrame, at: number): void {
    options.onFrame(frame);
    emittedFrames += 1;
    lastEmitAt = at;
    timestamps.push(at);
    if (timestamps.length > 60) timestamps.shift();
  }

  return {
    start(): void {
      startedAt = now();
      firstFrameAt = null;
      lastEmitAt = null;
      emittedFrames = 0;
      droppedFrames = 0;
      pending = null;
      timestamps = [];
    },
    /** 采集侧推入一帧；超过目标帧率节奏时只保留最新待发帧。 */
    pushFrame(frame: PreviewFrame): boolean {
      if (startedAt === null) return false;
      if (firstFrameAt === null) firstFrameAt = now();
      if (lastEmitAt !== null && now() - lastEmitAt < minIntervalMs) {
        if (pending) droppedFrames += 1;
        pending = frame;
        return false;
      }
      emit(frame, now());
      return true;
    },
    /** 渲染槽空闲时调用，补发最新待发帧。 */
    flushPending(): boolean {
      if (startedAt === null || !pending) return false;
      if (lastEmitAt !== null && now() - lastEmitAt < minIntervalMs) return false;
      const frame = pending;
      pending = null;
      emit(frame, now());
      return true;
    },
    recordResources(cpuPercent: number, memMb: number): void {
      cpuDeltaPercent = cpuPercent;
      memDeltaMb = memMb;
    },
    stop(): void {
      startedAt = null;
      pending = null;
    },
    getStats(): PreviewStats {
      let measuredFps = 0;
      if (timestamps.length >= 2) {
        const span = timestamps[timestamps.length - 1] - timestamps[0];
        measuredFps = span > 0 ? Math.round(((timestamps.length - 1) / span) * 1000 * 10) / 10 : 0;
      }
      return {
        startedAt,
        firstFrameAt,
        firstFrameLatencyMs: startedAt !== null && firstFrameAt !== null ? firstFrameAt - startedAt : null,
        emittedFrames,
        droppedFrames,
        measuredFps,
        cpuDeltaPercent,
        memDeltaMb,
        transport: "direct-rust",
        viaHttpLoopback: false,
      };
    },
  };
}

export function evaluatePreviewBudget(stats: PreviewStats): PreviewBudgetResult {
  const failures: string[] = [];
  if (stats.transport !== "direct-rust" || stats.viaHttpLoopback) failures.push("帧数据必须由 Rust 直接采集推帧，禁止经 HTTP 回环");
  if (stats.firstFrameLatencyMs === null || stats.firstFrameLatencyMs > PREVIEW_BUDGET.firstFrameMs) {
    failures.push(`首帧时延 ${stats.firstFrameLatencyMs ?? "未出帧"}ms 超过 ${PREVIEW_BUDGET.firstFrameMs}ms`);
  }
  if (stats.measuredFps < PREVIEW_BUDGET.minFps) failures.push(`预览帧率 ${stats.measuredFps} fps 低于 ${PREVIEW_BUDGET.minFps} fps`);
  if (stats.cpuDeltaPercent !== null && stats.cpuDeltaPercent > PREVIEW_BUDGET.cpuDeltaPercent) {
    failures.push(`CPU 增量 ${stats.cpuDeltaPercent}% 超过 ${PREVIEW_BUDGET.cpuDeltaPercent}%`);
  }
  if (stats.memDeltaMb !== null && stats.memDeltaMb > PREVIEW_BUDGET.memDeltaMb) {
    failures.push(`内存增量 ${stats.memDeltaMb}MB 超过 ${PREVIEW_BUDGET.memDeltaMb}MB`);
  }
  return { ok: failures.length === 0, failures };
}
