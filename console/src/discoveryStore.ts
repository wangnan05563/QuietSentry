import { invoke } from "@tauri-apps/api/core";

export interface DiscoveredDevice {
  name: string;
  host: string;
  port: number;
  fingerprint: string;
  addresses: string[];
  fullname: string;
}

export interface DiscoveryReport {
  devices: DiscoveredDevice[];
  manualFallback: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  elapsedMs: number;
}

export async function discoverDevices(timeoutMs = 3000): Promise<DiscoveryReport> {
  return invoke<DiscoveryReport>("discover_devices", { timeoutMs });
}
