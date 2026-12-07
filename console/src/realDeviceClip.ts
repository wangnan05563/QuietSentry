import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";
import type { ClipPart } from "./clipStore";

export interface RealClipFile {
  filePath: string;
  byteLength: number;
  contentType: string;
  part: ClipPart;
}

export interface RealClipSource extends RealClipFile {
  url: string;
}

/** 片段只落在本机临时缓存；页面拿到 asset URL，配对令牌不会进入 WebView。 */
export async function loadRealClip(
  host: string,
  port: number,
  eventId: number,
  part: ClipPart,
): Promise<RealClipSource> {
  if (!hasTauriRuntime()) {
    throw new Error("浏览器预览没有 Tauri Rust core，无法读取真机片段。");
  }
  const file = await invoke<RealClipFile>("real_device_clip", {
    host,
    port,
    eventId,
    part,
  });
  return { ...file, url: convertFileSrc(file.filePath) };
}

export async function cleanupRealClips(paths: string[]): Promise<number> {
  if (!hasTauriRuntime() || paths.length === 0) return 0;
  try {
    return await invoke<number>("real_device_clip_cleanup", { paths });
  } catch {
    // 临时缓存清理失败不应影响事件详情关闭；下次启动仍可由系统清理临时目录。
    return 0;
  }
}
