import type { UnifiedState } from "./crossStatus";
import { inQuietHours, type QuietHours } from "./ai/alertPolicy";
import type { Device, SecurityEvent } from "./types";

/** 三期 PC 端连接监控（16 号 PRD §5.3–§5.6 / PCM-FR-01~10）。 */

export const POLL_MS = 2000;
export const PROBE_TIMEOUT_MS = 1500;
export const RTT_JITTER_MS = 150;
export const RTT_JITTER_STREAK = 3;
export const BITRATE_LOW_RATIO = 0.5;
export const BITRATE_LOW_MIN_MS = 10_000;
export const BITRATE_MEDIAN_WINDOW = 30;
export const RECONNECT_MISS_THRESHOLD = 2;
export const OFFLINE_MISS_THRESHOLD = 5;
export const OFFLINE_DURATION_MS = 15_000;
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 8000;
export const LOW_FREQ_AFTER_ATTEMPTS = 10;
export const LOW_FREQ_INTERVAL_MS = 30_000;
export const HEARTBEAT_WARN_MS = 60_000;
export const HEARTBEAT_ERROR_MS = 180_000;
export const MAX_LOG_PER_DEVICE = 5000;
export const SAMPLE_BUFFER = 1800;
export const UPTIME_CELLS = 60;
export const MAX_DEVICES = 5;
export const MAX_CONCURRENT_PROBES = 4;
export const NOTIFY_COOLDOWN_MS = 60_000;
export const STORAGE_LOW_MB = 1024;

export type ConnectionQuality = "good" | "jitter";
export type ConnectionState = Extract<
  UnifiedState,
  | "unknown"
  | "discovering"
  | "unpaired"
  | "connecting"
  | "online"
  | "reconnecting"
  | "offline"
  | "paused"
  | "masked"
  | "auth_expired"
  | "insecure"
  | "error"
>;
export type DeviceCondition =
  | "normal"
  | "record_only"
  | "throttled"
  | "collect_stale"
  | "paused"
  | "masked"
  | "heat_stop"
  | "low_battery_stop"
  | "time_limit"
  | "camera_unavailable"
  | "node_stopped";
export const CONNECTION_LOG_CATEGORIES: LogCategory[] = [
  "DISCOVERY",
  "PAIR",
  "TLS",
  "HEARTBEAT",
  "STREAM",
  "EVENT",
  "AUTH",
  "STATE",
  "CAMERA",
];
export type LogLevel = "INFO" | "WARN" | "ERROR";
export type LogCategory =
  | "DISCOVERY"
  | "PAIR"
  | "TLS"
  | "HEARTBEAT"
  | "STREAM"
  | "EVENT"
  | "AUTH"
  | "STATE"
  | "CAMERA";

export interface ConnectionSample {
  t: number;
  ok: boolean;
  rttMs: number | null;
  errorCode: string | null;
  bitrateKbps: number | null;
  heartbeatAgeMs: number | null;
  battery: number | null;
  thermal: number | null;
  viewers: number | null;
  paused: boolean;
  masked: boolean;
  throttled: boolean;
  stoppedReason: string;
}

export interface ConnectionLog {
  id: string;
  t: number;
  deviceId: string;
  level: LogLevel;
  category: LogCategory;
  code: string;
  message: string;
}

export interface ProbeInput {
  now: number;
  ok: boolean;
  rttMs?: number | null;
  errorCode?: string | null;
  bitrateKbps?: number | null;
  heartbeatAgeMs?: number | null;
  battery?: number | null;
  thermal?: number | null;
  viewers?: number | null;
  paused?: boolean;
  masked?: boolean;
  throttled?: boolean;
  stoppedReason?: string;
  mode?: string;
  httpStatus?: number | null;
}

export interface StateTransition {
  t: number;
  from: ConnectionState;
  to: ConnectionState;
  code: string;
  durationMs: number;
}

export interface DeviceProbeStatus {
  deviceId: string;
  state: ConnectionState;
  quality: ConnectionQuality;
  condition: DeviceCondition;
  lastOkAt: number | null;
  lastAttemptAt: number | null;
  lastRttMs: number | null;
  lastBitrateKbps: number | null;
  lastHeartbeatAgeMs: number | null;
  lastSample: ConnectionSample | null;
  consecutiveMiss: number;
  attempts: number;
  nextRetryAt: number | null;
  retryDelayMs: number;
  lowFrequency: boolean;
  offlineSince: number | null;
  recoveredAt: number | null;
  lastOfflineMs: number;
  uptime: Array<boolean | null>;
  transitions: StateTransition[];
}

export function backoffDelay(attempt: number): number {
  if (attempt <= 0) return 0;
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.min(attempt - 1, 4), BACKOFF_MAX_MS);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 正交工况判定（PRD §5.4）：按优先级返回唯一展示项。 */
export function describeCondition(input: {
  paused?: boolean;
  masked?: boolean;
  stoppedReason?: string;
  heartbeatAgeMs?: number | null;
  mode?: string;
  throttled?: boolean;
  unavailableReason?: string | null;
  nodeRunning?: boolean;
}): DeviceCondition {
  const reason = (input.stoppedReason ?? "none").toLowerCase();
  if (input.paused) return "paused";
  if (input.masked) return "masked";
  if (reason === "heat_stop") return "heat_stop";
  if (reason === "low_battery_stop") return "low_battery_stop";
  if (reason === "time_limit") return "time_limit";
  if (input.unavailableReason) return "camera_unavailable";
  if (input.nodeRunning === false) return "node_stopped";
  if ((input.heartbeatAgeMs ?? 0) > HEARTBEAT_WARN_MS && !(reason !== "none" && input.mode === "idle")) {
    return "collect_stale";
  }
  if (input.throttled) return "throttled";
  if (input.mode === "record_only") return "record_only";
  return "normal";
}

export const CONDITION_COPY: Record<DeviceCondition, { label: string; action: string }> = {
  normal: { label: "采集正常", action: "无" },
  record_only: { label: "仅记录模式", action: "不触发事件告警" },
  throttled: { label: "降载中：已降低码率/帧率", action: "接电或降温可恢复" },
  collect_stale: { label: "采集疑似中断", action: "检查设备前台服务与省电策略" },
  paused: { label: "已被 Owner 暂停", action: "在设备端恢复" },
  masked: { label: "隐私遮罩中", action: "由设备端解除" },
  heat_stop: { label: "热保护停止", action: "降温并接电后由设备端恢复" },
  low_battery_stop: { label: "低电量停止", action: "接电后由设备端恢复" },
  time_limit: { label: "达到限时自动停止", action: "在设备端调整限时设置" },
  camera_unavailable: { label: "摄像头不可用", action: "检查相机权限、占用或重新连接摄像头" },
  node_stopped: { label: "本机节点已停止", action: "在「PC 摄像头」页启动节点" },
};

let logSeq = 0;
export function makeLog(
  deviceId: string,
  level: LogLevel,
  category: LogCategory,
  code: string,
  message: string,
  t = Date.now(),
): ConnectionLog {
  logSeq += 1;
  return { id: `log-${t}-${logSeq}`, t, deviceId, level, category, code, message };
}

/** 多设备日志中心：每设备 5000 条上限，筛选与脱敏复制。 */
export class ConnectionLogStore {
  private logs: ConnectionLog[] = [];
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn();
  }
  add(entry: ConnectionLog): void {
    this.logs.push(entry);
    const perDevice = new Map<string, number>();
    for (let i = this.logs.length - 1; i >= 0; i -= 1) {
      const id = this.logs[i].deviceId;
      const count = (perDevice.get(id) ?? 0) + 1;
      perDevice.set(id, count);
      if (count > MAX_LOG_PER_DEVICE) this.logs.splice(i, 1);
    }
    this.emit();
  }
  all(): ConnectionLog[] {
    return [...this.logs];
  }
  forDevice(deviceId: string): ConnectionLog[] {
    return this.logs.filter((entry) => entry.deviceId === deviceId);
  }
  filter(options: { level?: LogLevel | "ALL"; deviceId?: string; category?: LogCategory; keyword?: string }): ConnectionLog[] {
    const keyword = options.keyword?.trim().toLowerCase();
    return this.logs.filter((entry) => {
      if (options.level && options.level !== "ALL" && entry.level !== options.level) return false;
      if (options.deviceId && entry.deviceId !== options.deviceId) return false;
      if (options.category && entry.category !== options.category) return false;
      if (keyword && !`${entry.message} ${entry.code}`.toLowerCase().includes(keyword)) return false;
      return true;
    });
  }
  clear(): void {
    this.logs = [];
    this.emit();
  }
}

/** 单设备链路探测定时判定器（纯函数式输入时间，便于单测）。 */
export class ConnectionProbeTracker {
  readonly deviceId: string;
  private samples: ConnectionSample[] = [];
  private probeOkHistory: boolean[] = [];
  private rttStreak = 0;
  private bitrateLowSince: number | null = null;
  private lastHeartbeatLevel: "ok" | "warn" | "error" = "ok";
  private jitterActive = false;
  private lastTransitionAt: number;
  status: DeviceProbeStatus;

  constructor(deviceId: string, now = Date.now()) {
    this.deviceId = deviceId;
    this.lastTransitionAt = now;
    this.status = {
      deviceId,
      state: "connecting",
      quality: "good",
      condition: "normal",
      lastOkAt: null,
      lastAttemptAt: null,
      lastRttMs: null,
      lastBitrateKbps: null,
      lastHeartbeatAgeMs: null,
      lastSample: null,
      consecutiveMiss: 0,
      attempts: 0,
      nextRetryAt: null,
      retryDelayMs: 0,
      lowFrequency: false,
      offlineSince: null,
      recoveredAt: null,
      lastOfflineMs: 0,
      uptime: [],
      transitions: [],
    };
  }

  getSamples(): ConnectionSample[] {
    return [...this.samples];
  }

  private transition(to: ConnectionState, code: string, now: number, log: (entry: ConnectionLog) => void, message: string) {
    const from = this.status.state;
    if (from !== to) {
      this.status.transitions.unshift({
        t: now,
        from,
        to,
        code,
        durationMs: Math.max(0, now - this.lastTransitionAt),
      });
      this.status.transitions = this.status.transitions.slice(0, 10);
      this.lastTransitionAt = now;
      const level: LogLevel = to === "offline" || to === "auth_expired" || to === "error" || to === "insecure" ? "ERROR" : to === "online" ? "INFO" : "WARN";
      log(makeLog(this.deviceId, level, "STATE", code, message, now));
    }
    this.status.state = to;
  }

  record(input: ProbeInput, log: (entry: ConnectionLog) => void): DeviceProbeStatus {
    const now = input.now;
    const paused = input.paused ?? false;
    const masked = input.masked ?? false;
    const stoppedReason = input.stoppedReason ?? "none";
    const sample: ConnectionSample = {
      t: now,
      ok: input.ok,
      rttMs: input.ok ? (input.rttMs ?? null) : null,
      errorCode: input.ok ? null : (input.errorCode ?? "E_TIMEOUT"),
      bitrateKbps: input.ok ? (input.bitrateKbps ?? null) : null,
      heartbeatAgeMs: input.ok ? (input.heartbeatAgeMs ?? null) : (this.status.lastHeartbeatAgeMs ?? null),
      battery: input.battery ?? null,
      thermal: input.thermal ?? null,
      viewers: input.viewers ?? null,
      paused,
      masked,
      throttled: input.throttled ?? false,
      stoppedReason,
    };
    this.samples.push(sample);
    if (this.samples.length > SAMPLE_BUFFER) this.samples.splice(0, this.samples.length - SAMPLE_BUFFER);
    this.status.lastAttemptAt = now;
    this.status.lastSample = sample;
    this.status.condition = describeCondition({
      paused,
      masked,
      stoppedReason,
      heartbeatAgeMs: sample.heartbeatAgeMs,
      throttled: sample.throttled,
      mode: input.mode,
    });

    if (input.errorCode === "E_FINGERPRINT_MISMATCH") {
      this.transition("insecure", "E_FINGERPRINT_MISMATCH", now, log, "证书指纹不一致，已停止连接，请核对指纹后手动处理");
      this.status.nextRetryAt = null;
      return this.status;
    }
    if (input.httpStatus === 401 || input.errorCode === "E_AUTH_EXPIRED") {
      this.status.consecutiveMiss += 1;
      this.transition("auth_expired", "E_AUTH_EXPIRED", now, log, "授权过期（HTTP 401），停止自动重连，请重新配对");
      this.status.nextRetryAt = null;
      return this.status;
    }

    if (input.ok) {
      const wasOffline = this.status.state === "offline";
      const wasReconnecting = this.status.state === "reconnecting" || this.status.state === "connecting";
      const downtime = this.status.offlineSince != null ? now - this.status.offlineSince : 0;
      this.recordUptime(true);
      this.status.lastOkAt = now;
      this.status.consecutiveMiss = 0;
      this.status.attempts = 0;
      this.status.lowFrequency = false;
      this.status.nextRetryAt = null;
      this.status.retryDelayMs = 0;
      this.status.offlineSince = null;
      this.status.lastRttMs = sample.rttMs;
      this.status.lastBitrateKbps = sample.bitrateKbps;
      this.status.lastHeartbeatAgeMs = sample.heartbeatAgeMs;

      this.updateJitter(sample, now, log, input.bitrateKbps ?? null);
      this.checkHeartbeat(sample.heartbeatAgeMs, now, log);

      if (wasOffline || wasReconnecting) {
        this.status.recoveredAt = now;
        this.status.lastOfflineMs = downtime;
        log(makeLog(this.deviceId, "INFO", "STATE", "E_RECOVERED", `连接已恢复，本次离线 ${Math.round(downtime / 1000)} 秒`, now));
      } else if (this.status.lastOkAt === now && this.status.lastAttemptAt === now && this.status.transitions.length === 0) {
        log(makeLog(this.deviceId, "INFO", "STATE", "E_PROBE_OK", "首次探测成功", now));
      }

      if (paused) {
        this.transition("paused", "E_COND_PAUSED", now, log, "设备已被 Owner 暂停采集，恢复需在设备端本机确认");
      } else if (masked) {
        this.transition("masked", "E_COND_MASKED", now, log, "设备处于隐私遮罩状态，输出画面已整幅涂黑（黑帧），链路探测仍正常");
      } else {
        this.transition("online", "E_PROBE_OK", now, log, "链路探测成功，设备在线");
      }
      this.status.quality = this.jitterActive ? "jitter" : "good";
      return this.status;
    }

    this.recordUptime(false);
    this.status.consecutiveMiss += 1;
    if (this.status.offlineSince == null) this.status.offlineSince = now;

    const offline = this.status.consecutiveMiss >= OFFLINE_MISS_THRESHOLD || now - this.status.offlineSince >= OFFLINE_DURATION_MS;
    if (offline) {
      if (this.status.state !== "offline") {
        this.transition("offline", "E_DEVICE_OFFLINE", now, log, "设备已离线：连续 5 次探测失败或离线已超过 15 秒");
      }
    } else if (this.status.consecutiveMiss >= RECONNECT_MISS_THRESHOLD && this.status.state !== "reconnecting") {
      this.transition("reconnecting", "E_RECONNECT_ATTEMPT", now, log, "连续探测失败，进入重连退避");
    }

    if (!paused && !masked) {
      this.status.attempts += 1;
      if (this.status.attempts >= LOW_FREQ_AFTER_ATTEMPTS) {
        if (!this.status.lowFrequency) {
          this.status.lowFrequency = true;
          log(makeLog(this.deviceId, "WARN", "STATE", "E_LOW_FREQ", "自动重试已满 10 次，改为每 30 秒低频探测", now));
        }
        this.status.retryDelayMs = LOW_FREQ_INTERVAL_MS;
      } else {
        this.status.retryDelayMs = backoffDelay(this.status.attempts);
        log(
          makeLog(
            this.deviceId,
            "WARN",
            "STATE",
            "E_RECONNECT_ATTEMPT",
            `连接中断，正在第 ${this.status.attempts} 次重连（${Math.round(this.status.retryDelayMs / 100) / 10} 秒后重试）`,
            now,
          ),
        );
      }
      this.status.nextRetryAt = now + this.status.retryDelayMs;
    }
    return this.status;
  }

  private recordUptime(ok: boolean) {
    this.status.uptime.push(ok);
    if (this.status.uptime.length > UPTIME_CELLS) this.status.uptime = this.status.uptime.slice(-UPTIME_CELLS);
    this.probeOkHistory.push(ok);
    if (this.probeOkHistory.length > 60) this.probeOkHistory = this.probeOkHistory.slice(-60);
  }

  getProbeHistory(): boolean[] {
    return [...this.probeOkHistory];
  }

  private updateJitter(sample: ConnectionSample, now: number, log: (entry: ConnectionLog) => void, bitrate: number | null) {
    if (sample.rttMs != null && sample.rttMs > RTT_JITTER_MS) this.rttStreak += 1;
    else this.rttStreak = 0;
    const rttJitter = this.rttStreak >= RTT_JITTER_STREAK;

    let bitrateJitter = false;
    if (bitrate != null && bitrate > 0) {
      const recent = this.samples
        .slice(-BITRATE_MEDIAN_WINDOW, -1)
        .map((item) => item.bitrateKbps)
        .filter((value): value is number => value != null && value > 0);
      const med = median(recent);
      if (med != null && bitrate < med * BITRATE_LOW_RATIO) {
        if (this.bitrateLowSince == null) this.bitrateLowSince = now;
        if (now - this.bitrateLowSince >= BITRATE_LOW_MIN_MS) bitrateJitter = true;
      } else {
        this.bitrateLowSince = null;
      }
    } else {
      this.bitrateLowSince = null;
    }

    const jitter = rttJitter || bitrateJitter;
    if (jitter && !this.jitterActive) {
      log(
        makeLog(
          this.deviceId,
          "WARN",
          "HEARTBEAT",
          "E_LINK_JITTER",
          bitrateJitter
            ? "链路出现波动：码率低于近 60 秒中位数 50% 且持续 10 秒"
            : "链路出现波动：连续 3 次延迟超过 150 ms",
          now,
        ),
      );
    }
    this.jitterActive = jitter;
  }

  private checkHeartbeat(ageMs: number | null, now: number, log: (entry: ConnectionLog) => void) {
    if (ageMs == null) return;
    const level: "ok" | "warn" | "error" = ageMs > HEARTBEAT_ERROR_MS ? "error" : ageMs > HEARTBEAT_WARN_MS ? "warn" : "ok";
    const previous = this.lastHeartbeatLevel;
    if (level === previous) return;
    this.lastHeartbeatLevel = level;
    if (level === "warn") {
      log(makeLog(this.deviceId, "WARN", "HEARTBEAT", "E_HEARTBEAT_STALE", `链路可达但采集心跳已 ${Math.round(ageMs / 1000)} 秒未刷新`, now));
    } else if (level === "error") {
      log(makeLog(this.deviceId, "ERROR", "HEARTBEAT", "E_HEARTBEAT_STALE", `采集心跳已 ${Math.round(ageMs / 1000)} 秒未刷新，疑似中断`, now));
    } else if (previous !== "ok") {
      log(makeLog(this.deviceId, "INFO", "HEARTBEAT", "E_HEARTBEAT_OK", "采集心跳恢复正常", now));
    }
  }

  manualRetry(now: number, log: (entry: ConnectionLog) => void) {
    this.status.nextRetryAt = now;
    log(makeLog(this.deviceId, "INFO", "STATE", "E_MANUAL_RETRY", "手动立即重试", now));
  }
}

export interface FleetKpi {
  online: number;
  total: number;
  avgLatencyP50: number | null;
  probeSuccessRate: number | null;
  probeSuccessPoints: number;
  events24h: number;
  latencySeries: number[];
  successSeries: number[];
}

export function summarizeFleet(trackers: ConnectionProbeTracker[], events: SecurityEvent[], now: number): FleetKpi {
  const total = trackers.length;
  const online = trackers.filter((t) => t.status.state === "online").length;
  const rtts: number[] = [];
  for (const tracker of trackers) {
    for (const sample of tracker.getSamples()) {
      if (sample.ok && sample.t > now - 60_000 && sample.rttMs != null) rtts.push(sample.rttMs);
    }
  }
  let points = 0;
  let okPoints = 0;
  for (const tracker of trackers) {
    const history = tracker.getProbeHistory().slice(-60);
    points += history.length;
    okPoints += history.filter(Boolean).length;
  }
  const events24h = events.filter((event) => {
    const ms = event.occurredAtMs ?? Date.parse(event.occurredAt);
    return Number.isFinite(ms) && ms >= now - 24 * 3600_000 && ms <= now;
  }).length;
  const latencySeries = trackers.length
    ? Array.from({ length: 30 }, (_, index) => {
        const bucketStart = now - (30 - index) * POLL_MS;
        const values = trackers
          .map((tracker) => {
            const sample = tracker.getSamples().filter((s) => s.ok && s.rttMs != null && s.t >= bucketStart && s.t < bucketStart + POLL_MS).pop();
            return sample?.rttMs ?? null;
          })
          .filter((value): value is number => value != null);
        return median(values) ?? 0;
      })
    : [];
  const successSeries = trackers.length
    ? Array.from({ length: 30 }, (_, index) => {
        const history = trackers.map((tracker) => tracker.getProbeHistory().slice(-(30 - index)));
        const all = history.flat();
        return all.length ? Math.round((all.filter(Boolean).length / all.length) * 100) : 0;
      })
    : [];
  return {
    online,
    total,
    avgLatencyP50: median(rtts),
    probeSuccessRate: points > 0 ? okPoints / points : null,
    probeSuccessPoints: points,
    events24h,
    latencySeries,
    successSeries,
  };
}

/** 容量：最多 5 台，远端并发探测 4 台，超出排队；本机通道不占名额。 */
export function planProbeQueue(entries: Array<{ id: string; local?: boolean }>): {
  active: string[];
  queued: string[];
  overCapacity: boolean;
} {
  const active: string[] = [];
  const queued: string[] = [];
  let remoteActive = 0;
  for (const entry of entries) {
    if (entry.local) active.push(entry.id);
    else if (remoteActive < MAX_CONCURRENT_PROBES) {
      active.push(entry.id);
      remoteActive += 1;
    } else queued.push(entry.id);
  }
  return { active, queued, overCapacity: entries.length > MAX_DEVICES };
}

export interface MissedEventSummary {
  count: number;
  from: number;
  to: number;
  top: Array<{ id: number; title: string; occurredAt: string; type: string }>;
}

/** 重连后错过事件摘要：最多 500 条，无新增返回 null（不画 0 条卡片）。 */
export function summarizeMissedEvents(events: SecurityEvent[], sinceMs: number, limit = 500): MissedEventSummary | null {
  const matched = events
    .map((event) => ({ event, ms: event.occurredAtMs ?? Date.parse(event.occurredAt) }))
    .filter((item) => Number.isFinite(item.ms) && item.ms > sinceMs)
    .sort((a, b) => a.ms - b.ms)
    .slice(0, limit);
  if (matched.length === 0) return null;
  return {
    count: matched.length,
    from: matched[0].ms,
    to: matched[matched.length - 1].ms,
    top: matched.slice(-3).map(({ event }) => ({
      id: event.id,
      title: event.title,
      occurredAt: event.occurredAt,
      type: event.type,
    })),
  };
}

export async function fetchMissedEvents(
  fetcher: (params: { since: number; limit: number; before?: string }) => Promise<{ events: SecurityEvent[]; nextCursor?: string | null }>,
  sinceMs: number,
  max = 500,
): Promise<{ events: SecurityEvent[]; truncated: boolean; pages: number }> {
  const events: SecurityEvent[] = [];
  let before: string | undefined;
  let pages = 0;
  let truncated = false;
  while (events.length < max && pages < 20) {
    const res = await fetcher({ since: sinceMs, limit: 50, before });
    pages += 1;
    events.push(...res.events);
    if (events.length >= max) {
      if (res.nextCursor || events.length > max) truncated = true;
      events.splice(max);
      break;
    }
    if (!res.nextCursor) break;
    before = res.nextCursor;
  }
  return { events, truncated, pages };
}

export interface LocalAlert {
  code: string;
  title: string;
  body: string;
  deviceId: string;
  at: number;
}

export interface AlertNotifierOptions {
  /** 免打扰时段读取器（实时读取，默认不启用）。紧急告警（401/指纹变更）仍推送。 */
  quietHours?: () => QuietHours | undefined;
  /** 被免打扰压制时的回调（仍保留在历史与日志中，不发送系统通知）。 */
  onSuppressed?: (alert: LocalAlert, reason: string) => void;
}

/** 本地异常通知与 60 秒冷却去重（PCM-FR-07）。 */
export class LocalAlertNotifier {
  private lastSent = new Map<string, number>();
  readonly history: LocalAlert[] = [];
  readonly suppressed: Array<{ code: string; deviceId: string; at: number; reason: string }> = [];
  constructor(
    private readonly sender?: (alert: LocalAlert) => void,
    private readonly options: AlertNotifierOptions = {},
  ) {}

  evaluate(deviceId: string, status: DeviceProbeStatus, now: number): LocalAlert | null {
    const sample = status.lastSample;
    const errorCode = (sample?.errorCode ?? "").toUpperCase();
    const thermal = sample?.thermal ?? 0;
    const battery = sample?.battery;
    const batteryLow = battery != null && battery >= 0 && battery <= 20;
    const code =
      status.state === "offline"
        ? "E_DEVICE_OFFLINE"
        : status.state === "auth_expired"
          ? "E_AUTH_EXPIRED"
          : errorCode.includes("FINGERPRINT")
            ? "E_FINGERPRINT_CHANGED"
            : status.condition === "heat_stop"
              ? "E_COND_HEAT_STOP"
              : status.condition === "low_battery_stop"
                ? "E_COND_LOW_BATTERY_STOP"
                : thermal >= 2
                  ? "E_COND_HEAT"
                  : batteryLow
                    ? "E_COND_LOW_BATTERY"
                    : (sample?.heartbeatAgeMs ?? 0) > HEARTBEAT_ERROR_MS
                      ? "E_HEARTBEAT_STALE"
                      : null;
    if (!code) return null;
    const titleMap: Record<string, string> = {
      E_DEVICE_OFFLINE: "设备已离线",
      E_AUTH_EXPIRED: "设备授权过期",
      E_FINGERPRINT_CHANGED: "设备证书指纹变更",
      E_COND_HEAT_STOP: "设备热保护停止",
      E_COND_HEAT: "设备热保护降载",
      E_COND_LOW_BATTERY_STOP: "设备低电量停止",
      E_COND_LOW_BATTERY: "设备电量偏低",
      E_HEARTBEAT_STALE: "采集心跳超时",
    };
    const alert: LocalAlert = {
      code,
      title: titleMap[code] ?? "设备异常",
      body: `设备 ${deviceId} · ${titleMap[code] ?? code}。请打开详情查看原因与下一步。`,
      deviceId,
      at: now,
    };
    const urgent = code === "E_AUTH_EXPIRED" || code === "E_FINGERPRINT_CHANGED";
    if (!urgent && inQuietHours(this.options.quietHours?.(), now)) {
      this.suppressed.push({ code, deviceId, at: now, reason: "quiet_hours" });
      this.options.onSuppressed?.(alert, "quiet_hours");
      return null;
    }
    const key = `${deviceId}:${code}`;
    const last = this.lastSent.get(key);
    if (last != null && now - last < NOTIFY_COOLDOWN_MS) return null;
    this.history.push(alert);
    this.lastSent.set(key, now);
    this.sender?.(alert);
    return alert;
  }
}

export interface DiagnosticBundle {
  filename: string;
  markdown: string;
  json: string;
}

export interface DiagnosticPcCameraSummary {
  nodeRunning: boolean;
  cameraRunning: boolean;
  paused: boolean;
  masked: boolean;
  httpPort: number;
  httpsPort: number;
  watching: number;
  maxViewers: number;
  grants: number;
  mdnsName: string;
  identityFingerprint: string;
  tlsFingerprint: string;
}

const SENSITIVE_PATTERNS = [
  /qs_lr_[a-f0-9]{8,}/i,
  /\bBearer\s+(?!\[redacted\])[A-Za-z0-9._-]{8,}/i,
  /"?(token|pairCode|pairingCode|recoveryCode|invite|password|secret|authorization)"?\s*[:=]\s*"?(?!\[redacted\])[^\s",}]+/i,
  /(配对码|恢复码|邀请码)\s*[:=：]\s*(?!\[redacted\])[^\s",}]+/,
  /[?&](token|pairCode|pairingCode|recoveryCode|invite)=(?!\[redacted\])[A-Za-z0-9._-]+/i,
  /data:image\/[a-z0-9.+-]+;base64,/i,
  /\/9j\/[A-Za-z0-9+/=]{16,}/,
];

export function scanSensitive(text: string): string[] {
  const hits: string[] = [];
  for (const pattern of SENSITIVE_PATTERNS) {
    const match = text.match(pattern);
    if (match) hits.push(match[0].slice(0, 24));
  }
  return hits;
}

export function redactText(text: string): string {
  return text
    .replace(/qs_lr_[a-f0-9]+/gi, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/([?&](?:token|pairCode|pairingCode|recoveryCode|invite)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(^|[\s"'])(token=)[^&\s"']+/gi, "$1$2[redacted]")
    .replace(/("?(?:token|pairCode|pairingCode|recoveryCode|invite|password|secret|authorization)"?\s*[:=]\s*"?)[^\s",}]+/gi, "$1[redacted]")
    .replace(/((?:配对码|恢复码|邀请码)\s*[:=：]\s*)[^\s",}]+/g, "$1[redacted]")
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "[帧数据已移除]")
    .replace(/\/9j\/[A-Za-z0-9+/=]{16,}/g, "[帧数据已移除]");
}

function downsample24h(samples: ConnectionSample[], now: number): Array<{ hour: number; ok: number; total: number; avgRttMs: number | null }> {
  const buckets = new Map<number, { ok: number; total: number; rttSum: number; rttCount: number }>();
  for (const sample of samples) {
    if (sample.t < now - 24 * 3600_000) continue;
    const hour = Math.floor(sample.t / 3600_000);
    const bucket = buckets.get(hour) ?? { ok: 0, total: 0, rttSum: 0, rttCount: 0 };
    bucket.total += 1;
    if (sample.ok) bucket.ok += 1;
    if (sample.rttMs != null) {
      bucket.rttSum += sample.rttMs;
      bucket.rttCount += 1;
    }
    buckets.set(hour, bucket);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, b]) => ({ hour, ok: b.ok, total: b.total, avgRttMs: b.rttCount ? Math.round(b.rttSum / b.rttCount) : null }));
}

/** 脱敏诊断包导出（PCM-FR-09）：Markdown + JSON，生成前扫描 0 命中。 */
export function buildDiagnosticBundle(
  device: Pick<Device, "name" | "host" | "port" | "role" | "securityMode" | "fingerprint"> & { version?: string; tlsPort?: number; discovery?: string },
  tracker: ConnectionProbeTracker,
  logs: ConnectionLog[],
  now = Date.now(),
  pcCamera: DiagnosticPcCameraSummary | null = null,
): DiagnosticBundle {
  const recentLogs = logs
    .filter((entry) => entry.deviceId === tracker.deviceId)
    .slice(-500)
    .map((entry) => ({ ...entry, message: redactText(entry.message) }));
  const cameraLogs = logs
    .filter((entry) => entry.category === "CAMERA")
    .slice(-50)
    .map((entry) => `${new Date(entry.t).toISOString()} [${entry.level}] ${entry.code} ${redactText(entry.message)}`);
  const samples = tracker.getSamples().slice(-180);
  const downsample = downsample24h(tracker.getSamples(), now);
  const safeDevice = {
    name: redactText(device.name),
    host: device.host,
    httpPort: device.port,
    tlsPort: device.tlsPort ?? null,
    role: device.role,
    securityMode: device.securityMode,
    fingerprintPrefix: device.fingerprint ? device.fingerprint.slice(0, 12) : null,
    discovery: device.discovery ?? "manual",
    version: device.version ?? "unknown",
  };
  const safePcCamera = pcCamera
    ? {
        nodeRunning: pcCamera.nodeRunning,
        cameraRunning: pcCamera.cameraRunning,
        paused: pcCamera.paused,
        masked: pcCamera.masked,
        httpPort: pcCamera.httpPort,
        httpsPort: pcCamera.httpsPort,
        watching: pcCamera.watching,
        maxViewers: pcCamera.maxViewers,
        grants: pcCamera.grants,
        mdnsName: redactText(pcCamera.mdnsName),
        identityFingerprintPrefix: pcCamera.identityFingerprint.slice(0, 17),
        tlsFingerprintPrefix: pcCamera.tlsFingerprint.slice(0, 17),
      }
    : null;
  const timestamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const safeName = device.name.replace(/[^\w\u4e00-\u9fa5-]+/g, "_");
  const filename = `quietsentry-diagnostic-${safeName}-${timestamp}`;
  const jsonObj = {
    schema: "quietsentry.diagnostic.v1",
    generatedAt: now,
    device: safeDevice,
    status: tracker.status,
    pcCamera: safePcCamera,
    cameraLogs,
    logs: recentLogs,
    samples,
    downsample24h: downsample,
  };
  const markdown = [
    `# QuietSentry 诊断包 · ${safeDevice.name}`,
    "",
    `- 生成时间：${new Date(now).toISOString()}`,
    `- 版本：${safeDevice.version}`,
    `- 地址：${safeDevice.host}（HTTP ${safeDevice.httpPort}${safeDevice.tlsPort ? ` / TLS ${safeDevice.tlsPort}` : ""}）`,
    `- 角色：${safeDevice.role} · 安全模式：${safeDevice.securityMode} · 发现方式：${safeDevice.discovery}`,
    `- 证书指纹（前 12 位）：${safeDevice.fingerprintPrefix ?? "—"}`,
    `- 当前状态：${tracker.status.state} · 工况：${tracker.status.condition} · 质量：${tracker.status.quality}`,
    "",
    "## 本机 PC 摄像头节点",
    safePcCamera
      ? [
          `- 节点：${safePcCamera.nodeRunning ? "运行中" : "已停止"} · 摄像头：${safePcCamera.cameraRunning ? (safePcCamera.paused ? "已暂停" : safePcCamera.masked ? "遮罩中" : "采集中") : "未开启"}`,
          `- 端口：HTTP ${safePcCamera.httpPort} / HTTPS ${safePcCamera.httpsPort} · mDNS：${safePcCamera.mdnsName || "—"}`,
          `- 观看：${safePcCamera.watching}/${safePcCamera.maxViewers} · 授权：${safePcCamera.grants}`,
          `- 配对身份指纹（前 17 位）：${safePcCamera.identityFingerprintPrefix}`,
          `- TLS 证书指纹（前 17 位）：${safePcCamera.tlsFingerprintPrefix}`,
          `- 最近 CAMERA 日志：${cameraLogs.length ? "" : "无"}`,
          ...cameraLogs.slice(-10).map((line) => `  - ${line}`),
        ].join("\n")
      : "- 未提供本机节点摘要",
    "",
    "## 最近 180 个探测样本（6 分钟）",
    "```json",
    JSON.stringify(samples, null, 2),
    "```",
    "",
    "## 24 小时降采样摘要",
    "```json",
    JSON.stringify(downsample, null, 2),
    "```",
    "",
    "## 最近 500 条日志",
    ...recentLogs.map((entry) => `- ${new Date(entry.t).toISOString()} [${entry.level}] [${entry.category}] ${entry.code} ${entry.message}`),
  ].join("\n");
  const json = JSON.stringify(jsonObj, null, 2);
  const hits = [...scanSensitive(markdown), ...scanSensitive(json)];
  if (hits.length > 0) throw new Error(`诊断包含敏感字段，已中止导出：${hits.join(", ")}`);
  return { filename, markdown, json };
}

export const STATE_TONE: Record<ConnectionState, "ok" | "warn" | "danger" | "muted" | "accent"> = {
  unknown: "muted",
  discovering: "accent",
  unpaired: "warn",
  connecting: "accent",
  online: "ok",
  reconnecting: "warn",
  offline: "danger",
  paused: "warn",
  masked: "muted",
  auth_expired: "danger",
  insecure: "danger",
  error: "danger",
};

export function relativeAge(ms: number | null | undefined, _now: number): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} 秒`;
  return `${Math.round(ms / 60_000)} 分钟`;
}

export function retryCountdown(status: DeviceProbeStatus, now: number): string {
  if (status.state !== "reconnecting" && status.state !== "offline") return "—";
  if (status.nextRetryAt == null) return "—";
  const left = Math.max(0, status.nextRetryAt - now);
  return `${Math.ceil(left / 1000)} 秒`;
}
