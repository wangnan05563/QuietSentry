import type { Device, Preferences, SecurityEvent } from "./types";

export type PairingError =
  | "host_required"
  | "port_invalid"
  | "http_only"
  | "code_invalid"
  | "device_limit"
  | null;

export const CONSOLE_DEVICE_LIMIT = 5;
export const MAX_SIMULTANEOUS_STREAMS = 4;

export function validatePairing(
  host: string,
  port: number,
  code: string,
  deviceCount: number,
): PairingError {
  if (!host.trim()) return "host_required";
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "port_invalid";
  if (port === 80 || port === 8080) return "http_only";
  if (!/^\d{6}$/.test(code)) return "code_invalid";
  if (deviceCount >= CONSOLE_DEVICE_LIMIT) return "device_limit";
  return null;
}

export function canPauseCapture(device: Device): boolean {
  return device.role === "Owner" && device.state === "online";
}

export function isCachedFrame(
  device: Device,
  mode: "live" | "cached",
): boolean {
  return (
    mode === "cached" ||
    device.state === "offline" ||
    device.state === "paused" ||
    device.state === "masked"
  );
}

export function filterEvents(
  events: SecurityEvent[],
  devices: Device[],
  query: string,
  eventType: string,
): SecurityEvent[] {
  const normalized = query.trim().toLowerCase();
  return events.filter((event) => {
    const device = devices.find((item) => item.id === event.deviceId);
    const matchesQuery =
      !normalized ||
      `${event.title} ${device?.name ?? ""}`.toLowerCase().includes(normalized);
    return matchesQuery && (eventType === "all" || event.type === eventType);
  });
}

export function quotaPercent(prefs: Preferences): number {
  if (prefs.cacheQuotaGb <= 0) return 0;
  return Math.min(100, Math.round((prefs.cacheUsedGb / prefs.cacheQuotaGb) * 100));
}

export function canAddStream(activeStreams: number): boolean {
  return activeStreams < MAX_SIMULTANEOUS_STREAMS;
}
