import type { StreamKind } from "./types";

export type { StreamKind } from "./types";

export interface StreamProfile {
  label: string;
  resolution: string;
  fps: number;
  bitrate: string;
}

/**
 * MJPEG 预览不是录制码流：主/子码流都来自设备端 640x480 的分析帧，
 * 子码流再缩到 320x240；这里必须写实际值，不能沿用录制的 1080p/720p 口径。
 */
export const streamProfiles: Record<StreamKind, StreamProfile> = {
  main: { label: "主码流", resolution: "640×480", fps: 10, bitrate: "≈ 1.5 Mbps" },
  sub: { label: "子码流", resolution: "320×240", fps: 10, bitrate: "≈ 0.5 Mbps" },
  auto: { label: "自动码流", resolution: "主码流起手 · 慢时降子码流", fps: 0, bitrate: "动态" },
};

export function streamProfile(stream: StreamKind): StreamProfile {
  return streamProfiles[stream];
}

/** 主码流首帧失败时回退子码流；auto 已由设备端负责降级，不再二次切换。 */
export function fallbackStream(stream: StreamKind, mainFrameFailed: boolean): StreamKind {
  return stream === "main" && mainFrameFailed ? "sub" : stream;
}

export interface MjpegEndpoint {
  url: string;
  contentType: string;
  transport: "HTTPS";
  stream: StreamKind;
}

/** 与 Android `DeviceServer.BOUNDARY`、Rust `REAL_DEVICE_BOUNDARY` 一致；分帧行为 `--quietsentry-frame`。 */
const BOUNDARY = "quietsentry-frame";

/**
 * 与 Rust 端一致的 HTTPS MJPEG 端点规则，浏览器预览不构造 http 地址。
 * 设备端实际路由是 /api/live?quality=...；/api/stream/*.mjpeg 并不存在。
 * 该地址仍需要 x-auth-token，不能当作匿名 URL 直接打开。
 */
export function buildMjpegEndpoint(host: string, port: number, stream: StreamKind): MjpegEndpoint {
  if (!host.trim() || host.includes("://") || host.includes("/") || host.includes("?")) {
    throw new Error("设备地址只能是主机名或 IP");
  }
  if (port === 0 || port === 80 || port === 8080) {
    throw new Error("HTTP-only 端口不提供 MJPEG 流");
  }
  return {
    url: `https://${host}:${port}/api/live?quality=${stream}`,
    contentType: `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
    transport: "HTTPS",
    stream,
  };
}
