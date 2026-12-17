/**
 * 远程观看流媒体验证口径（PRD v1.2 §11.1 NFR-PCM-10 / §5.7.2）。
 *
 * 验收指标：
 * - LAN HTTPS 首帧 P95 ≤ 2.0 s；
 * - 主码流 640×480@10 连续 10 分钟无断流；
 * - 5 路并发时发送进程 CPU ≤ 25%；
 * - 与 Android 码流口径一致：同一编码帧被所有观看端复用（一次编码，多次分发）。
 */

/** 首帧时延预算 P95（ms）。 */
export const FIRST_FRAME_P95_BUDGET_MS = 2000;
/** 主码流连续观看时长（10 分钟）。 */
export const MAIN_STREAM_DURATION_MS = 10 * 60 * 1000;
/** 主码流帧率。 */
export const MAIN_STREAM_FPS = 10;
/** 断流判定：相邻两帧间隔超过 1 s（10 帧周期）视为断流。 */
export const STREAM_GAP_TOLERANCE_MS = 1000;
/** 发送进程 CPU 上限（%）。 */
export const SENDER_CPU_LIMIT_PERCENT = 25;
/** 最大并发观看路数。 */
export const MAX_VIEWERS = 5;

export interface EncodedFrame {
  seq: number;
  width: number;
  height: number;
  capturedAt: number;
  /** 编码后的 JPEG 字节。 */
  bytes: Uint8Array;
}

export interface FrameDelivery {
  viewerId: string;
  frame: EncodedFrame;
}

/**
 * 一次编码、多路复用：5 路观看端收到的是同一个 `EncodedFrame` 引用（同 seq、同字节），
 * 即「与 Android 码流口径一致，复用同一编码帧」。
 */
export function broadcastFrame(frame: EncodedFrame, viewerIds: string[]): FrameDelivery[] {
  return viewerIds.map((viewerId) => ({ viewerId, frame }));
}

export function percentile(values: number[], p: number): number {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const index = Math.min(sorted.length - 1, Math.ceil(clamped * sorted.length) - 1);
  return sorted[index];
}

export interface RemoteViewingSample {
  /** 每路观看会话从发起连接到收到首帧的时延（ms）。 */
  firstFrameLatenciesMs: number[];
  /** 主码流全部帧的采集时间戳（ms，按时间升序）。 */
  frameTimestampsMs: number[];
  /** 发送进程在 5 路并发期间的 CPU 占用（%）。 */
  senderCpuPercent: number;
  /** 各观看端收到的帧序号序列（用于校验是否复用同一编码帧）。 */
  viewerSeqs: number[][];
}

export interface RemoteViewingVerdict {
  firstFrameP95Ms: number;
  firstFramePassed: boolean;
  streamDurationMs: number;
  frameCount: number;
  expectedFrames: number;
  maxGapMs: number;
  continuityPassed: boolean;
  senderCpuPercent: number;
  cpuPassed: boolean;
  frameReusePassed: boolean;
  passed: boolean;
}

/** 按 NFR-PCM-10 四条口径逐项判定。 */
export function evaluateRemoteViewing(sample: RemoteViewingSample): RemoteViewingVerdict {
  const firstFrameP95Ms = percentile(sample.firstFrameLatenciesMs, 0.95);
  const firstFramePassed = sample.firstFrameLatenciesMs.length > 0 && firstFrameP95Ms <= FIRST_FRAME_P95_BUDGET_MS;

  const times = [...sample.frameTimestampsMs].sort((a, b) => a - b);
  const streamDurationMs = times.length >= 2 ? times[times.length - 1] - times[0] : 0;
  const expectedFrames = Math.floor((streamDurationMs / 1000) * MAIN_STREAM_FPS) + 1;
  let maxGapMs = 0;
  for (let i = 1; i < times.length; i += 1) maxGapMs = Math.max(maxGapMs, times[i] - times[i - 1]);
  const continuityPassed =
    streamDurationMs >= MAIN_STREAM_DURATION_MS &&
    times.length >= expectedFrames &&
    maxGapMs <= STREAM_GAP_TOLERANCE_MS;

  const cpuPassed = Number.isFinite(sample.senderCpuPercent) && sample.senderCpuPercent <= SENDER_CPU_LIMIT_PERCENT;

  // 复用同一编码帧：任一时序位置在所有观看端上的 seq 必须完全一致，且各端帧数相同。
  let frameReusePassed = sample.viewerSeqs.length > 0;
  if (frameReusePassed) {
    const base = sample.viewerSeqs[0];
    if (base.length === 0) frameReusePassed = false;
    for (const seqs of sample.viewerSeqs) {
      if (seqs.length !== base.length) {
        frameReusePassed = false;
        break;
      }
      for (let i = 0; i < base.length; i += 1) {
        if (seqs[i] !== base[i]) {
          frameReusePassed = false;
          break;
        }
      }
      if (!frameReusePassed) break;
    }
  }

  return {
    firstFrameP95Ms,
    firstFramePassed,
    streamDurationMs,
    frameCount: times.length,
    expectedFrames,
    maxGapMs,
    continuityPassed,
    senderCpuPercent: sample.senderCpuPercent,
    cpuPassed,
    frameReusePassed,
    passed: firstFramePassed && continuityPassed && cpuPassed && frameReusePassed,
  };
}