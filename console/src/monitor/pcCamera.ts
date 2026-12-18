import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { assertAllowedIpcCommand } from "./ipcAllowlist";

/** 本机 PC 摄像头运行时桥接（PRD v1.2 PCM-FR-18）。 */

export interface CameraDeviceInfo {
  id: string;
  index: number;
  name: string;
  lens: string;
  available: boolean;
}

export interface CameraError {
  code: string;
  message: string;
}

export interface PcCameraStatus {
  enabled: boolean;
  running: boolean;
  paused: boolean;
  masked: boolean;
  mirror: boolean;
  zoom: number;
  deviceId: string | null;
  deviceName: string | null;
  width: number;
  height: number;
  targetFps: number;
  actualFps: number;
  bitrateKbps: number;
  powerSource: string;
  frameSeq: number;
  lastFrameAt: number | null;
  lastError: CameraError | null;
  lens: string;
  audio: boolean;
}

export interface CameraFrame {
  jpegBase64: string;
  byteLength: number;
  width: number;
  height: number;
  capturedAt: number;
  masked: boolean;
  seq: number;
}

export interface CameraPreviewEvent {
  jpegBase64: string;
  width: number;
  height: number;
  capturedAt: number;
  fps: number;
  bitrateKbps: number;
  masked: boolean;
  seq: number;
}

export function hasTauriCameraRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  assertAllowedIpcCommand(command);
  return invoke<T>(command, args);
}

export async function listPcCameras(): Promise<CameraDeviceInfo[]> {
  if (!hasTauriCameraRuntime()) return [];
  return call<CameraDeviceInfo[]>("pc_camera_list");
}

export async function getPcCameraStatus(): Promise<PcCameraStatus | null> {
  if (!hasTauriCameraRuntime()) return null;
  return call<PcCameraStatus>("pc_camera_status");
}

export async function enablePcCamera(deviceIndex?: number): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_enable", { deviceIndex });
}

/** 预热句柄：只建 MF 会话不取流，用于把首次启用首帧压到 1.5s 内（T09163）。 */
export async function prewarmPcCamera(deviceIndex?: number): Promise<void> {
  if (!hasTauriCameraRuntime()) return;
  await call<void>("pc_camera_prewarm", { deviceIndex });
}

export async function disablePcCamera(): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_disable");
}

export async function setPcCameraPaused(paused: boolean): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_set_paused", { paused });
}

export async function setPcCameraMasked(masked: boolean): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_set_masked", { masked });
}

export async function setPcCameraMirror(mirror: boolean): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_set_mirror", { mirror });
}

export async function setPcCameraZoom(zoom: number): Promise<PcCameraStatus> {
  return call<PcCameraStatus>("pc_camera_set_zoom", { zoom });
}

export async function capturePcCameraSnapshot(): Promise<CameraFrame> {
  return call<CameraFrame>("pc_camera_snapshot");
}

export async function onPcCameraPreview(handler: (frame: CameraPreviewEvent) => void): Promise<UnlistenFn> {
  if (!hasTauriCameraRuntime()) return () => undefined;
  return listen<CameraPreviewEvent>("camera://preview", (event) => handler(event.payload));
}

/** PC 摄像头节点服务（PRD v1.2 §5.1~5.7，允许安卓/其他 PC 远程接入）。 */

export interface CameraNodeViewer {
  id: string;
  name: string;
  platform: string;
  role: string;
  connectedAt: number;
  rttMs: number;
  bitrateKbps: number;
  lens: string;
  zoom: number;
}

export interface CameraNodeLog {
  id: string;
  t: number;
  level: string;
  category: string;
  code: string;
  message: string;
  role: string | null;
  source: string | null;
}

export interface PcCameraNodeStatus {
  enabled: boolean;
  nodeRunning: boolean;
  cameraOn: boolean;
  deviceLabel: string;
  lens: string;
  lenses: string[];
  zoom: number;
  zoomMin: number;
  zoomMax: number;
  zoomSupported: boolean;
  paused: boolean;
  masked: boolean;
  mirror: boolean;
  viewers: CameraNodeViewer[];
  watching: number;
  maxViewers: number;
  pairCode: string;
  pairCodeExpiresAt: number;
  pairFailStreak: number;
  pairLockedUntil: number;
  httpPort: number;
  httpsPort: number;
  identityFingerprint: string;
  tlsFingerprint: string;
  mdnsName: string;
  qrPayload: string;
  unavailableReason: string | null;
  localIp: string;
  mdnsRegistered: boolean;
  portChanged: boolean;
  upnpEnabled: boolean;
  natTraversal: string;
  grants: number;
  startedAt: number | null;
  lastError: string | null;
}

export async function getPcCameraNodeStatus(): Promise<PcCameraNodeStatus | null> {
  if (!hasTauriCameraRuntime()) return null;
  return call<PcCameraNodeStatus>("pc_camera_node_status");
}

export async function startPcCameraNode(): Promise<PcCameraNodeStatus> {
  return call<PcCameraNodeStatus>("pc_camera_node_start");
}

export async function stopPcCameraNode(): Promise<PcCameraNodeStatus> {
  return call<PcCameraNodeStatus>("pc_camera_node_stop");
}

export async function refreshPcCameraPairCode(): Promise<PcCameraNodeStatus> {
  return call<PcCameraNodeStatus>("pc_camera_node_refresh_code");
}

export async function clearPcCameraGrants(): Promise<PcCameraNodeStatus> {
  return call<PcCameraNodeStatus>("pc_camera_node_clear_grants");
}

export async function readPcCameraNodeLogs(limit?: number): Promise<CameraNodeLog[]> {
  if (!hasTauriCameraRuntime()) return [];
  return call<CameraNodeLog[]>("pc_camera_node_logs", { limit });
}