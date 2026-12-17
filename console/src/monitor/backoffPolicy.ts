import { DEGRADE_INTERVAL_MS, DEGRADE_TIMEOUT_HITS, DEGRADE_WINDOW, POLL_MS, RECOVER_SUCCESS_STREAK } from "./config";

export interface ProbeOutcome {
  ts: number;
  timedOut: boolean;
  /** 超时是否属于设备端排队（设备忙/处理不过来），区别于网络侧丢包超时。 */
  deviceQueued: boolean;
}

export interface BackoffState {
  intervalMs: number;
  degraded: boolean;
  label: "正常" | "已降频";
  reason: string;
  consecutiveSuccess: number;
  windowTimeouts: number;
}

/**
 * 重连退让机制（PRD NFR-PCM-13）：
 * - 连续 5 次探测中 ≥2 次 1500ms 超时且属设备端排队 → 降频到 3000ms 并标「已降频」；
 * - 连续 10 次成功恢复 2000ms；
 * - 非设备排队的超时（网络抖动/丢包）不触发降频，且本模块绝不据此判定离线。
 */
export function createReconnectBackoff(policy: { pollMs?: number; degradeMs?: number; degradeWindow?: number; degradeHits?: number; recoverStreak?: number } = {}) {
  const baseIntervalMs = policy.pollMs ?? POLL_MS;
  const degradedIntervalMs = policy.degradeMs ?? DEGRADE_INTERVAL_MS;
  const windowSize = policy.degradeWindow ?? DEGRADE_WINDOW;
  const hitsNeeded = policy.degradeHits ?? DEGRADE_TIMEOUT_HITS;
  const recoverStreak = policy.recoverStreak ?? RECOVER_SUCCESS_STREAK;

  const window: ProbeOutcome[] = [];
  let degraded = false;
  let consecutiveSuccess = 0;
  let reason = "正常探测节奏";

  return {
    recordProbe(outcome: ProbeOutcome): BackoffState {
      window.push({ ...outcome });
      while (window.length > windowSize) window.shift();
      if (!outcome.timedOut) {
        consecutiveSuccess += 1;
        if (degraded && consecutiveSuccess >= recoverStreak) {
          degraded = false;
          reason = `连续 ${recoverStreak} 次成功，恢复 ${baseIntervalMs}ms`;
        }
      } else {
        consecutiveSuccess = 0;
        const queuedHits = window.filter((item) => item.timedOut && item.deviceQueued).length;
        if (queuedHits >= hitsNeeded) {
          degraded = true;
          reason = `最近 ${windowSize} 次探测中 ${queuedHits} 次设备端排队超时，降频到 ${degradedIntervalMs}ms`;
        }
      }
      return this.getState();
    },
    getState(): BackoffState {
      return {
        intervalMs: degraded ? degradedIntervalMs : baseIntervalMs,
        degraded,
        label: degraded ? "已降频" : "正常",
        reason,
        consecutiveSuccess,
        windowTimeouts: window.filter((item) => item.timedOut).length,
      };
    },
    /** 退让只影响探测节奏，不产生离线判定。 */
    impliesOffline(): boolean {
      return false;
    },
    reset(): void {
      window.length = 0;
      degraded = false;
      consecutiveSuccess = 0;
      reason = "正常探测节奏";
    },
  };
}