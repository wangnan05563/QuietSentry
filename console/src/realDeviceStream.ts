import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { hasTauriRuntime } from "./auditStore";

/** main/sub 为固定码流；auto 由设备端按写入速度单向降级（热降载时 sub 可能无帧）。 */
export type StreamKind = "main" | "sub" | "auto";

export type RealStreamState = "connecting" | "streaming" | "reconnecting" | "failed" | "stopped";

export interface RealDeviceFramePayload {
  host: string;
  port: number;
  stream: StreamKind;
  jpegBase64: string;
  byteLength: number;
  capturedAt: string;
}

export interface RealDeviceStreamStatePayload {
  host: string;
  port: number;
  state: RealStreamState;
  reason: string;
  delayMs: number;
  attempt: number;
}

/** 设备键与 Rust 侧注册表一致：host:port。 */
export function realDeviceStreamKey(host: string, port: number): string {
  return `${host}:${port}`;
}

export async function startRealDeviceStream(
  host: string,
  port: number,
  stream: StreamKind,
): Promise<void> {
  if (!hasTauriRuntime()) return;
  await invoke("real_device_stream_start", { host, port, stream });
}

export async function stopRealDeviceStream(host: string, port: number): Promise<void> {
  if (!hasTauriRuntime()) return;
  await invoke("real_device_stream_stop", { host, port });
}

export async function isRealDeviceStreamActive(host: string, port: number): Promise<boolean> {
  if (!hasTauriRuntime()) return false;
  return invoke<boolean>("real_device_stream_active", { host, port });
}

export function onRealDeviceFrame(
  handler: (payload: RealDeviceFramePayload) => void,
): Promise<UnlistenFn> {
  return listen<RealDeviceFramePayload>("real-device-frame", (event) => handler(event.payload));
}

export function onRealDeviceStreamState(
  handler: (payload: RealDeviceStreamStatePayload) => void,
): Promise<UnlistenFn> {
  return listen<RealDeviceStreamStatePayload>("real-device-stream", (event) =>
    handler(event.payload),
  );
}

/**
 * 帧率统计：只保留窗口内的到达时间，用于 UI 显示。
 * 不参与渲染，避免「为了算 fps 而每帧 setState」。
 */
export function createFrameMeter(windowMs = 2000) {
  const stamps: number[] = [];
  return {
    push(now = performance.now()) {
      stamps.push(now);
      while (stamps.length > 0 && now - stamps[0] > windowMs) stamps.shift();
    },
    fps(now = performance.now()) {
      while (stamps.length > 0 && now - stamps[0] > windowMs) stamps.shift();
      return stamps.length / (windowMs / 1000);
    },
    reset() {
      stamps.length = 0;
    },
  };
}

export function isStreamLive(state: RealStreamState | undefined): boolean {
  return state === "streaming";
}

/** UI 文案：区分「拉流中 / 重连 / 失败 / 已停止」，失败要能看出是授权还是证书。 */
export function streamStateLabel(state: RealStreamState | undefined, reason?: string): string {
  switch (state) {
    case "streaming":
      return "MJPEG 拉流中";
    case "connecting":
      return "正在建立拉流";
    case "reconnecting":
      return reason ? `拉流重连中：${reason}` : "拉流重连中";
    case "failed":
      return reason ? `拉流已停止：${reason}` : "拉流已停止";
    case "stopped":
      return "拉流已停止";
    default:
      return "快照轮询";
  }
}
