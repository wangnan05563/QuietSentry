/**
 * PC 端监控统一探测与退让配置（PRD v1.2 §11.4 / NFR-PCM-01 / NFR-PCM-13）。
 *
 * 所有阈值与周期只在这里定义一处，Rust 侧 `src-tauri/src/monitor.rs` 保持同值；
 * 两端都不得再各自硬编码魔数。
 */

/** 证书指纹规范长度（SHA-256 十六进制字符数，与 Rust cert_pin 校验一致）。 */
export const CERT_FINGERPRINT_LENGTH = 64;
export const POLL_MS = 2000;
export const PROBE_TIMEOUT_MS = 1500;
export const MAX_CONCURRENT_PROBES = 4;
export const MAX_MANAGED_DEVICES = 5;

export const JITTER_RTT_MS = 150;
export const JITTER_CONSECUTIVE = 3;

export const RECONNECT_MISS = 2;
export const OFFLINE_MS = 15_000;
export const OFFLINE_MISS = 5;

export const STALE_PROBE_MS = 30_000;
export const HEARTBEAT_WARN_MS = 60_000;
export const HEARTBEAT_ERROR_MS = 180_000;

export const RECONNECT_MAX_ATTEMPTS = 10;
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 8000;
export const LOW_FREQ_RECONNECT_MS = 30_000;

export const DEGRADE_INTERVAL_MS = 3000;
export const DEGRADE_WINDOW = 5;
export const DEGRADE_TIMEOUT_HITS = 2;
export const RECOVER_SUCCESS_STREAK = 10;

export const SAMPLE_RING_SIZE = 1800;
export const LOG_RING_SIZE = 5000;

export const CAM_MAIN = "640x480";
export const CAM_SUB = "320x240";
export const CAM_FPS = 10;
export const CAM_PREVIEW_FPS = 15;
export const CAM_ZOOM_MIN = 1.0;
export const CAM_ZOOM_MAX = 4.0;
export const CAM_ZOOM_STEPS = [1, 1.5, 2, 2.5, 3, 3.5, 4] as const;
export const CAM_MAX_VIEWERS = 5;
export const CAM_PAIR_CODE_TTL_MS = 300_000;
export const CAM_PAIR_CODE_MAX_FAILS = 5;
export const CAM_PAIR_CODE_COOLDOWN_MS = 30_000;
export const CAM_RETRY_BUSY_MS = 3000;
export const PC_NODE_HTTP_RANGE: readonly [number, number] = [8080, 8099];
export const PC_NODE_HTTPS_RANGE: readonly [number, number] = [8443, 8462];
export const PC_NODE_HTTP_START = 8081;

export interface ProbePolicy {
  pollMs: number;
  probeTimeoutMs: number;
  maxConcurrentProbes: number;
  maxManagedDevices: number;
  offlineMs: number;
  offlineMiss: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  reconnectMaxAttempts: number;
  degradeIntervalMs: number;
  degradeWindow: number;
  degradeTimeoutHits: number;
  recoverSuccessStreak: number;
}

export const DEFAULT_PROBE_POLICY: ProbePolicy = {
  pollMs: POLL_MS,
  probeTimeoutMs: PROBE_TIMEOUT_MS,
  maxConcurrentProbes: MAX_CONCURRENT_PROBES,
  maxManagedDevices: MAX_MANAGED_DEVICES,
  offlineMs: OFFLINE_MS,
  offlineMiss: OFFLINE_MISS,
  backoffBaseMs: BACKOFF_BASE_MS,
  backoffMaxMs: BACKOFF_MAX_MS,
  reconnectMaxAttempts: RECONNECT_MAX_ATTEMPTS,
  degradeIntervalMs: DEGRADE_INTERVAL_MS,
  degradeWindow: DEGRADE_WINDOW,
  degradeTimeoutHits: DEGRADE_TIMEOUT_HITS,
  recoverSuccessStreak: RECOVER_SUCCESS_STREAK,
};

/** 第 attempt 次重连的退避延迟：500ms × 2^min(attempt,4)，封顶 8000ms（attempt 从 0 起）。 */
export function backoffDelayMs(attempt: number, policy: Pick<ProbePolicy, "backoffBaseMs" | "backoffMaxMs"> = DEFAULT_PROBE_POLICY): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const raw = policy.backoffBaseMs * 2 ** Math.min(safeAttempt, 4);
  return Math.min(raw, policy.backoffMaxMs);
}

/** 达到 RECONNECT_MAX_ATTEMPTS 后转入 30s 低频重连，而不是停止重试。 */
export function reconnectIntervalMs(attempt: number, policy: Pick<ProbePolicy, "backoffBaseMs" | "backoffMaxMs" | "reconnectMaxAttempts" | "pollMs"> = DEFAULT_PROBE_POLICY): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  if (safeAttempt >= policy.reconnectMaxAttempts) {
    return LOW_FREQ_RECONNECT_MS;
  }
  return backoffDelayMs(safeAttempt, policy);
}

/** 正常探测 2s；资源告急降频时 3s，只拉长间隔不影响离线判定。 */
export function effectiveProbeInterval(degraded: boolean, policy: Pick<ProbePolicy, "pollMs" | "degradeIntervalMs"> = DEFAULT_PROBE_POLICY): number {
  return degraded ? policy.degradeIntervalMs : policy.pollMs;
}

/** 供前端设置页展示的只读快照，避免 UI 自行抄一份数字造成漂移。 */
export function describeMonitorConfig(policy: ProbePolicy = DEFAULT_PROBE_POLICY) {
  return {
    pollMs: policy.pollMs,
    probeTimeoutMs: policy.probeTimeoutMs,
    maxConcurrentProbes: policy.maxConcurrentProbes,
    maxManagedDevices: policy.maxManagedDevices,
    offlineMs: policy.offlineMs,
    offlineMiss: policy.offlineMiss,
    backoffBaseMs: policy.backoffBaseMs,
    backoffMaxMs: policy.backoffMaxMs,
    reconnectMaxAttempts: policy.reconnectMaxAttempts,
    degradeIntervalMs: policy.degradeIntervalMs,
    degradeWindow: policy.degradeWindow,
    degradeTimeoutHits: policy.degradeTimeoutHits,
    recoverSuccessStreak: policy.recoverSuccessStreak,
  };
}
