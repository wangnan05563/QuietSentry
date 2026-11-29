import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";
import { roleCan } from "./domain";
import type { Role } from "./types";

export interface PauseAuthorization {
  allowed: boolean;
  code: string;
  message: string;
}

export type PauseObservation = "pending" | "confirmed" | "not_running" | "unauthorized" | "invalid";

export interface PausePollStep {
  observation: PauseObservation;
  code: string;
  nextDelayMs: number;
  expired: boolean;
}

export const PAUSE_POLL_INTERVAL_MS = 500;
export const PAUSE_POLL_TIMEOUT_MS = 30_000;

export function evaluatePauseStatus(body: string, elapsedMs: number): PausePollStep {
  const expired = elapsedMs >= PAUSE_POLL_TIMEOUT_MS;
  let parsed: { running?: boolean; paused?: boolean };
  try {
    parsed = JSON.parse(body) as { running?: boolean; paused?: boolean };
  } catch {
    return { observation: "invalid", code: "invalid_status", nextDelayMs: 0, expired: true };
  }
  if (parsed.running === false) {
    return { observation: "not_running", code: "not_running", nextDelayMs: 0, expired: true };
  }
  if (parsed.paused === true) {
    return { observation: "confirmed", code: "paused_confirmed", nextDelayMs: 0, expired };
  }
  if (parsed.paused === false) {
    return expired
      ? { observation: "pending", code: "pause_timeout", nextDelayMs: 0, expired: true }
      : { observation: "pending", code: "pending", nextDelayMs: PAUSE_POLL_INTERVAL_MS, expired: false };
  }
  return { observation: "unauthorized", code: "unauthorized", nextDelayMs: 0, expired: true };
}

export async function pollPauseConfirmation(
  probe: () => Promise<string>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
  clock: () => number = () => performance.now(),
): Promise<PausePollStep> {
  const started = clock();
  for (;;) {
    const body = await probe();
    const step = evaluatePauseStatus(body, clock() - started);
    if (step.observation !== "pending" || step.expired) return step;
    await sleep(step.nextDelayMs);
  }
}

export async function precheckPause(role: Role, deviceState: string): Promise<PauseAuthorization> {
  if (hasTauriRuntime()) {
    return invoke<PauseAuthorization>("pause_precheck", { role, deviceState });
  }
  if (!roleCan(role, "pause_capture")) {
    return { allowed: false, code: "owner_required", message: "只有 Owner 可以暂停采集。" };
  }
  if (deviceState !== "online") {
    return { allowed: false, code: "device_not_online", message: `设备状态为 ${deviceState}，不能暂停。` };
  }
  return { allowed: true, code: "ok", message: "允许发起暂停。" };
}

export async function requestPause(host: string, port: number): Promise<void> {
  if (!host.trim()) throw new Error("host_required");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port_invalid");
  if (port === 80 || port === 8080) throw new Error("http_only");
  throw new Error("no_transport: 当前未接入设备暂停 HTTP 通道；不会伪造成功");
}
