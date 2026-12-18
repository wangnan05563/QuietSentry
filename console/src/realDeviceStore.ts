import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";
import type { RealEventsPage } from "./realDeviceEvents";

export interface RealDeviceInfo {
  id: string;
  name: string;
  model: string;
  appVersion: string;
  mode: string;
  port: number;
  tlsPort: number;
  tlsFingerprint: string;
  hasOwner: boolean;
}

export interface RealCameraCapabilities {
  running: boolean;
  lens: string;
  lenses: string[];
  canSwitch: boolean;
  zoom: number;
  zoomMin: number;
  zoomMax: number;
  zoomSupported: boolean;
  zoomSteps: number[];
}

export interface RealDeviceStatus {
  mode: string;
  battery: number;
  charging: boolean;
  thermal: number;
  storageFreeMb: number;
  version: string;
  watching: number;
  maxViewers: number;
  grants: number;
  live: boolean;
  frameCached: boolean;
  lastEventAt: number;
  heartbeatAt: number;
  throttled: boolean;
  paused: boolean;
  masked: boolean;
  bitrateKbps: number;
  integration: boolean;
  stoppedReason: string;
  camera: RealCameraCapabilities;
  serverTime: number;
}

export interface RealPairResult {
  credentialId: string;
  deviceId: string;
  name: string;
  model: string;
  appVersion: string;
  host: string;
  port: number;
  fingerprint: string;
  role: string;
  status: RealDeviceStatus;
}

export interface RealFrameResult {
  jpegBase64: string;
  byteLength: number;
  capturedAt: string;
  status: RealDeviceStatus;
}

export async function readRealDeviceInfo(host: string, port: number): Promise<RealDeviceInfo> {
  return invoke<RealDeviceInfo>("real_device_info", { host, port });
}

export async function pairRealDevice(
  host: string,
  port: number,
  fingerprint: string,
  code: string,
): Promise<RealPairResult> {
  if (!hasTauriRuntime()) {
    throw new Error("浏览器预览没有 Tauri Rust core，无法访问真机 USB/HTTPS 接口。");
  }
  return invoke<RealPairResult>("real_device_pair", { host, port, fingerprint, code });
}

export async function readRealDeviceStatus(host: string, port: number): Promise<RealDeviceStatus> {
  return invoke<RealDeviceStatus>("real_device_status", { host, port });
}

export async function readRealDeviceCamera(host: string, port: number): Promise<RealCameraCapabilities> {
  return invoke<RealCameraCapabilities>("real_device_camera", { host, port });
}

export async function readRealDeviceFrame(host: string, port: number): Promise<RealFrameResult> {
  return invoke<RealFrameResult>("real_device_frame", { host, port });
}

/** 真机事件：since 为上一页最大 occurredAt，返回增量；首次传 0 取最近 N 条。 */
export async function readRealDeviceEvents(
  host: string,
  port: number,
  limit = 20,
  since = 0,
): Promise<RealEventsPage> {
  return invoke<RealEventsPage>("real_device_events", { host, port, limit, since });
}

/** 事件缩略图（AI 复核证据帧）：Rust 侧带配对令牌取回 JPEG，返回 base64。 */
export async function readRealDeviceThumbnail(
  host: string,
  port: number,
  eventId: number,
): Promise<string> {
  return invoke<string>("real_device_thumbnail", { host, port, eventId });
}

export async function removeRealDeviceCredential(host: string, port: number): Promise<boolean> {
  return invoke<boolean>("real_device_remove", { host, port });
}

export const realDeviceStopReasonLabels: Record<string, string> = {
  none: "正常",
  heat: "热保护降载",
  heat_stop: "热保护停止",
  low_battery: "低电量降载",
  low_battery_stop: "低电量停止",
  time_limit: "未接电 2 小时停止",
};

export function realDeviceStopReasonLabel(reason?: string): string {
  if (!reason) return "正常";
  return realDeviceStopReasonLabels[reason] ?? reason;
}
