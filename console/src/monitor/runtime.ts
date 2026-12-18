import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { assertAllowedIpcCommand } from "./ipcAllowlist";
import { assertLocalDirectHost } from "./localBoundary";

/** Tauri 运行时桥接：调用 Rust connection_monitor 命令并校验 IPC 白名单。 */

export interface RuntimeDeviceStatus {
  deviceId: string;
  state: string;
  quality: "good" | "jitter";
  condition: string;
  lastOkAt: number | null;
  lastAttemptAt: number | null;
  lastRttMs: number | null;
  lastBitrateKbps: number | null;
  lastHeartbeatAgeMs: number | null;
  consecutiveMiss: number;
  attempts: number;
  nextRetryAt: number | null;
  retryDelayMs: number;
  lowFrequency: boolean;
  offlineSince: number | null;
  recoveredAt: number | null;
  lastOfflineMs: number;
  uptime: boolean[];
  local: boolean;
  host: string;
  port: number;
}

export interface RuntimeSample {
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

export interface RuntimeLog {
  id: string;
  t: number;
  deviceId: string;
  level: "INFO" | "WARN" | "ERROR";
  category: string;
  code: string;
  message: string;
}

export interface RuntimeStats {
  registered: number;
  activeProbes: number;
  maxConcurrentObserved: number;
  totalProbes: number;
  totalFailures: number;
  logCount: number;
  degraded: boolean;
  pollMs: number;
}

export interface RuntimeProbeObservation {
  now?: number;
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
  httpStatus?: number | null;
  mode?: string | null;
  nodeRunning?: boolean | null;
}

export function hasTauriMonitorRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  assertAllowedIpcCommand(command);
  return invoke<T>(command, args);
}

export async function registerMonitorDevice(
  deviceId: string,
  host: string,
  port: number,
  local = false,
): Promise<void> {
  const safeHost = local && !host ? "127.0.0.1" : assertLocalDirectHost(host);
  await call("connection_monitor_register", { deviceId, host: safeHost, port, local });
}

export async function unregisterMonitorDevice(deviceId: string): Promise<boolean> {
  return call<boolean>("connection_monitor_unregister", { deviceId });
}

export async function listMonitorStatuses(): Promise<RuntimeDeviceStatus[]> {
  return call<RuntimeDeviceStatus[]>("connection_monitor_list");
}

export async function readMonitorSamples(deviceId: string, limit?: number): Promise<RuntimeSample[]> {
  return call<RuntimeSample[]>("connection_monitor_samples", { deviceId, limit });
}

export async function readMonitorLogs(filters: {
  deviceId?: string;
  level?: string;
  category?: string;
  keyword?: string;
  limit?: number;
} = {}): Promise<RuntimeLog[]> {
  return call<RuntimeLog[]>("connection_monitor_logs", filters);
}

export async function clearMonitorLogs(): Promise<void> {
  await call("connection_monitor_clear_logs");
}

export async function readMonitorStats(): Promise<RuntimeStats> {
  return call<RuntimeStats>("connection_monitor_stats");
}

export async function manualMonitorRetry(deviceId: string): Promise<void> {
  await call("connection_monitor_manual_retry", { deviceId });
}

export async function reportMonitorObservation(
  deviceId: string,
  observation: RuntimeProbeObservation,
): Promise<RuntimeDeviceStatus> {
  return call<RuntimeDeviceStatus>("connection_monitor_report", { deviceId, sample: observation });
}

export async function onMonitorUpdate(handler: () => void): Promise<UnlistenFn> {
  if (!hasTauriMonitorRuntime()) return () => undefined;
  return listen("monitor://update", () => handler());
}

/** 把 Console 已配对真机同步到 Rust 运行时；返回反注册清理函数。 */
export function syncMonitorDevices(devices: Array<{ id: number; host: string; port: number; real?: boolean }>): () => void {
  if (!hasTauriMonitorRuntime()) return () => undefined;
  const real = devices.filter((device) => device.real);
  for (const device of real) {
    void registerMonitorDevice(String(device.id), device.host, device.port, false).catch(() => undefined);
  }
  return () => {
    for (const device of real) {
      void unregisterMonitorDevice(String(device.id)).catch(() => undefined);
    }
  };
}