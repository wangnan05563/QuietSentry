import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface SnapshotReceipt {
  path: string;
  filename: string;
  bytes: number;
  capturedAt: string;
}

export function snapshotReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (text.includes("no_frame")) return "当前没有可保存的画面，请先打开实时流。";
  if (text.includes("invalid_frame")) return "当前帧不是完整 JPEG，无法保存。";
  return text;
}

export async function saveSnapshot(
  deviceName: string,
  capturedAt: string,
  frameBase64: string,
): Promise<SnapshotReceipt> {
  if (hasTauriRuntime()) {
    return invoke<SnapshotReceipt>("save_snapshot", { deviceName, capturedAt, frameBase64 });
  }
  if (!frameBase64.trim()) throw new Error("no_frame: 浏览器模式没有实时帧");
  const raw = frameBase64.replace(/^data:image\/jpeg;base64,/, "");
  const bytes = Uint8Array.from(atob(raw), (char) => char.charCodeAt(0));
  if (bytes.length < 4 || !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9)) {
    throw new Error("invalid_frame: 帧不完整");
  }
  return {
    path: `browser://snapshots/${deviceName}-${capturedAt}.jpg`,
    filename: `${deviceName}-${capturedAt}.jpg`,
    bytes: bytes.length,
    capturedAt,
  };
}
