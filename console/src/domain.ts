import type { Device, Preferences, Role, SecurityEvent } from "./types";

export type RoleCapability =
  | "view_live"
  | "pause_capture"
  | "export_snapshot"
  | "manage_authorizations"
  | "export_events";

const roleCapabilities: Record<Role, RoleCapability[]> = {
  Owner: ["view_live", "pause_capture", "export_snapshot", "manage_authorizations", "export_events"],
  Member: ["view_live", "export_snapshot", "export_events"],
  Guest: ["view_live"],
};

export function roleCan(role: Role, capability: RoleCapability): boolean {
  return roleCapabilities[role].includes(capability);
}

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
  return roleCan(device.role, "pause_capture") && device.state === "online";
}

export function canExportSnapshot(device: Device): boolean {
  return roleCan(device.role, "export_snapshot") && device.state !== "offline" && !device.masked;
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

/** 单 Console 最多纳管的真机数量（PRD §9.1）；演示设备不占名额。 */
export const MAX_MANAGED_DEVICES = 5;

/** 只统计通过配对纳管的真实设备；演示设备不占 5 台上限。 */
export function managedDeviceCount(devices: Device[]): number {
  return devices.filter((device) => device.real).length;
}
