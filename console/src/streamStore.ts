export type StreamKind = "main" | "sub";

export interface MjpegEndpoint {
  url: string;
  contentType: string;
  transport: "HTTPS";
  stream: StreamKind;
}

const BOUNDARY = "qs-frame";

/** 与 Rust 端一致的 HTTPS MJPEG 端点规则，浏览器预览不构造 http 地址。 */
export function buildMjpegEndpoint(host: string, port: number, stream: StreamKind): MjpegEndpoint {
  if (!host.trim() || host.includes("://") || host.includes("/") || host.includes("?")) {
    throw new Error("设备地址只能是主机名或 IP");
  }
  if (port === 0 || port === 80 || port === 8080) {
    throw new Error("HTTP-only 端口不提供 MJPEG 流");
  }
  return {
    url: `https://${host}:${port}/api/stream/${stream}.mjpeg`,
    contentType: `multipart/x-mixed-replace; boundary=--${BOUNDARY}`,
    transport: "HTTPS",
    stream,
  };
}
