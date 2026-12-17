import {
  DEFAULT_PROBE_POLICY,
  HEARTBEAT_ERROR_MS,
  HEARTBEAT_WARN_MS,
  JITTER_CONSECUTIVE,
  JITTER_RTT_MS,
  OFFLINE_MS,
  OFFLINE_MISS,
  RECONNECT_MISS,
  reconnectIntervalMs,
  type ProbePolicy,
} from "./config";

export type ConnectionPhase =
  | "unknown"
  | "connecting"
  | "online"
  | "reconnecting"
  | "offline"
  | "paused"
  | "masked"
  | "auth_expired"
  | "insecure";

export interface DeviceStatusFlags {
  paused?: boolean;
  masked?: boolean;
  heartbeatAt?: number;
}

export interface ConnectionSnapshot {
  phase: ConnectionPhase;
  phaseChangedAt: number;
  lastOkAt: number | null;
  consecutiveMisses: number;
  consecutiveSuccesses: number;
  reconnectAttempt: number;
  nextRetryAt: number | null;
  jitterStreak: number;
  linkJitter: boolean;
  lastHeartbeatAt: number | null;
  visibleLatencyMs: number | null;
}

export type ProbeOutcome = "ok" | "timeout" | "error" | "auth_expired" | "forbidden" | "tls";

export interface ProbeObservation {
  outcome: ProbeOutcome;
  now: number;
  rttMs?: number;
  /** 设备端状态变化时间戳（毫秒），用于计算状态可见时延。 */
  deviceChangedAt?: number;
  status?: DeviceStatusFlags;
}

/**
 * 重连与离线状态机（PRD §5.3 / §5.4 / §6.1 / NFR-PCM-02）。
 *
 * - 连续 2 次探测失败 → reconnecting，按 500ms×2^n 退避（封顶 8s，10 次后 30s 低频）；
 * - 连续 5 次失败或距上次成功 ≥15s → offline；
 * - 任一成功 → 回到 online 并清零尝试次数；
 * - 401 → auth_expired 终态；TLS/指纹失败 → insecure 终态；403 业务拒绝不改变连接状态；
 * - 设备端 paused / masked 覆盖 online 态显示；
 * - 连续 3 次 RTT >150ms 标记链路抖动。
 */
export function createConnectionStateMachine(policy: ProbePolicy = DEFAULT_PROBE_POLICY) {
  let snapshot: ConnectionSnapshot = {
    phase: "unknown",
    phaseChangedAt: 0,
    lastOkAt: null,
    consecutiveMisses: 0,
    consecutiveSuccesses: 0,
    reconnectAttempt: 0,
    nextRetryAt: null,
    jitterStreak: 0,
    linkJitter: false,
    lastHeartbeatAt: null,
    visibleLatencyMs: null,
  };

  function setPhase(phase: ConnectionPhase, now: number): void {
    if (snapshot.phase !== phase) {
      snapshot.phase = phase;
      snapshot.phaseChangedAt = now;
    }
  }

  function isTerminal(): boolean {
    return snapshot.phase === "auth_expired" || snapshot.phase === "insecure";
  }

  return {
    getSnapshot(): ConnectionSnapshot {
      return { ...snapshot };
    },
    /** 发起一轮探测前调用：首次进入 connecting。 */
    beginProbe(now: number): ConnectionPhase {
      if (snapshot.phase === "unknown") {
        setPhase("connecting", now);
      }
      return snapshot.phase;
    },
    observe(observation: ProbeObservation): ConnectionSnapshot {
      const { outcome, now } = observation;
      if (outcome === "auth_expired") {
        snapshot.nextRetryAt = null;
        setPhase("auth_expired", now);
        return this.getSnapshot();
      }
      if (outcome === "tls") {
        snapshot.nextRetryAt = null;
        setPhase("insecure", now);
        return this.getSnapshot();
      }
      if (outcome === "forbidden") {
        // 403 业务拒绝：连接与重连状态不受影响，不清除已有成功计数。
        return this.getSnapshot();
      }
      if (isTerminal()) {
        return this.getSnapshot();
      }

      if (outcome === "ok") {
        snapshot.consecutiveMisses = 0;
        snapshot.consecutiveSuccesses += 1;
        snapshot.reconnectAttempt = 0;
        snapshot.nextRetryAt = null;
        snapshot.lastOkAt = now;
        if (typeof observation.rttMs === "number") {
          snapshot.jitterStreak = observation.rttMs > JITTER_RTT_MS ? snapshot.jitterStreak + 1 : 0;
          snapshot.linkJitter = snapshot.jitterStreak >= JITTER_CONSECUTIVE;
        }
        if (observation.status?.heartbeatAt !== undefined) {
          snapshot.lastHeartbeatAt = observation.status.heartbeatAt;
        } else if (snapshot.lastHeartbeatAt === null || snapshot.phase !== "online") {
          snapshot.lastHeartbeatAt = now;
        }
        const flags = observation.status ?? {};
        if (flags.masked) {
          setPhase("masked", now);
        } else if (flags.paused) {
          setPhase("paused", now);
        } else {
          setPhase("online", now);
        }
        snapshot.visibleLatencyMs =
          observation.deviceChangedAt !== undefined && observation.deviceChangedAt > 0
            ? Math.max(0, now - observation.deviceChangedAt)
            : null;
        return this.getSnapshot();
      }

      // timeout / error：网络类失败
      snapshot.consecutiveMisses += 1;
      snapshot.consecutiveSuccesses = 0;
      if (snapshot.consecutiveMisses >= RECONNECT_MISS) {
        snapshot.reconnectAttempt += 1;
      }
      const retryIndex = Math.max(0, snapshot.reconnectAttempt - 1);
      const offlineByMs = snapshot.lastOkAt !== null && now - snapshot.lastOkAt >= policy.offlineMs;
      const offline = snapshot.consecutiveMisses >= policy.offlineMiss || offlineByMs;
      if (offline) {
        setPhase("offline", now);
        snapshot.nextRetryAt = now + reconnectIntervalMs(retryIndex, policy);
        return this.getSnapshot();
      }
      if (snapshot.consecutiveMisses >= RECONNECT_MISS) {
        snapshot.nextRetryAt = now + reconnectIntervalMs(retryIndex, policy);
        setPhase("reconnecting", now);
      }
      return this.getSnapshot();
    },
  };
}

/** 心跳年龄分级（PRD §5.3：60s 提醒、180s 错误）。 */
export function heartbeatAgeLevel(ageMs: number): "ok" | "warn" | "error" {
  if (ageMs >= HEARTBEAT_ERROR_MS) return "error";
  if (ageMs >= HEARTBEAT_WARN_MS) return "warn";
  return "ok";
}

export const HEARTBEAT_THRESHOLDS = {
  warnMs: HEARTBEAT_WARN_MS,
  errorMs: HEARTBEAT_ERROR_MS,
  offlineMs: OFFLINE_MS,
  offlineMiss: OFFLINE_MISS,
} as const;