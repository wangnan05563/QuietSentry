import { DEFAULT_PROBE_POLICY, type ProbePolicy } from "./config";

export interface ProbeResult {
  deviceId: string;
  outcome: "ok" | "timeout" | "error";
  startedAt: number;
  durationMs: number;
}

export interface ProbeSchedulerOptions {
  /** 单次状态探测；resolve 视为成功，reject 视为网络/HTTP 错误。 */
  probe: (deviceId: string, signal: AbortSignal) => Promise<void>;
  policy?: Pick<ProbePolicy, "pollMs" | "probeTimeoutMs" | "maxConcurrentProbes">;
  onResult?: (result: ProbeResult) => void;
}

export interface ProbeSchedulerStats {
  active: number;
  queued: number;
  maxConcurrentObserved: number;
  started: number;
  succeeded: number;
  timedOut: number;
  failed: number;
  serialSkips: number;
}

interface DeviceSlot {
  id: string;
  intervalMs: number;
  inFlight: boolean;
  lastStartedAt: number;
}

export interface ProbeScheduler {
  add(deviceId: string, intervalMs?: number): void;
  remove(deviceId: string): void;
  setIntervalMs(deviceId: string, intervalMs: number): void;
  start(): void;
  stop(): void;
  getStats(): ProbeSchedulerStats;
}

/**
 * 状态轮询调度器（PRD §6.2 / NFR-PCM-01）：
 * - 默认周期 2000ms，单次超时 1500ms；
 * - 同一设备串行（同一时刻至多 1 个状态连接）；
 * - 同一时刻最多 4 台设备并发，超出的设备排队等待空位。
 */
export function createProbeScheduler(options: ProbeSchedulerOptions): ProbeScheduler {
  const policy = {
    pollMs: options.policy?.pollMs ?? DEFAULT_PROBE_POLICY.pollMs,
    probeTimeoutMs: options.policy?.probeTimeoutMs ?? DEFAULT_PROBE_POLICY.probeTimeoutMs,
    maxConcurrentProbes: options.policy?.maxConcurrentProbes ?? DEFAULT_PROBE_POLICY.maxConcurrentProbes,
  };
  const devices = new Map<string, DeviceSlot>();
  const stats: ProbeSchedulerStats = {
    active: 0,
    queued: 0,
    maxConcurrentObserved: 0,
    started: 0,
    succeeded: 0,
    timedOut: 0,
    failed: 0,
    serialSkips: 0,
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  function schedule(): void {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!running) return;
    const now = Date.now();
    let nextDue = Infinity;
    for (const slot of devices.values()) {
      if (slot.inFlight) continue;
      const due = slot.lastStartedAt + slot.intervalMs;
      if (due < nextDue) nextDue = due;
    }
    if (nextDue === Infinity) return;
    const delay = Math.max(0, nextDue - now);
    timer = setTimeout(pump, delay);
  }

  function finish(slot: DeviceSlot, outcome: ProbeResult["outcome"], startedAt: number): void {
    stats.active = Math.max(0, stats.active - 1);
    slot.inFlight = false;
    slot.lastStartedAt = startedAt;
    const durationMs = Date.now() - startedAt;
    if (outcome === "ok") stats.succeeded += 1;
    else if (outcome === "timeout") stats.timedOut += 1;
    else stats.failed += 1;
    options.onResult?.({ deviceId: slot.id, outcome, startedAt, durationMs });
    schedule();
    // 有并发槽位腾出时立即让排队设备补位，避免多等一个定时器周期。
    if (running) pump();
  }

  function startProbe(slot: DeviceSlot): void {
    const startedAt = Date.now();
    slot.inFlight = true;
    stats.active += 1;
    stats.started += 1;
    stats.maxConcurrentObserved = Math.max(stats.maxConcurrentObserved, stats.active);
    const controller = new AbortController();
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      finish(slot, "timeout", startedAt);
    }, policy.probeTimeoutMs);

    Promise.resolve()
      .then(() => options.probe(slot.id, controller.signal))
      .then(
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          finish(slot, "ok", startedAt);
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          finish(slot, "error", startedAt);
        },
      );
  }

  function pump(): void {
    timer = null;
    if (!running) return;
    const now = Date.now();
    const dueSlots = [...devices.values()]
      .filter((slot) => !slot.inFlight && slot.lastStartedAt + slot.intervalMs <= now)
      .sort((a, b) => a.lastStartedAt + a.intervalMs - (b.lastStartedAt + b.intervalMs));
    for (const slot of dueSlots) {
      if (stats.active >= policy.maxConcurrentProbes) break;
      startProbe(slot);
    }
    stats.queued = [...devices.values()].filter(
      (slot) => !slot.inFlight && slot.lastStartedAt + slot.intervalMs <= now,
    ).length;
    schedule();
  }

  return {
    add(deviceId: string, intervalMs = policy.pollMs): void {
      if (devices.has(deviceId)) return;
      devices.set(deviceId, { id: deviceId, intervalMs, inFlight: false, lastStartedAt: -Infinity });
      schedule();
      if (running) pump();
    },
    remove(deviceId: string): void {
      devices.delete(deviceId);
      schedule();
    },
    setIntervalMs(deviceId: string, intervalMs: number): void {
      const slot = devices.get(deviceId);
      if (!slot) return;
      slot.intervalMs = Math.max(100, intervalMs);
      schedule();
    },
    start(): void {
      if (running) return;
      running = true;
      const now = Date.now();
      for (const slot of devices.values()) slot.lastStartedAt = now - slot.intervalMs;
      pump();
    },
    stop(): void {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    getStats(): ProbeSchedulerStats {
      return { ...stats };
    },
  };
}