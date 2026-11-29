export type DisconnectKind = "network" | "timeout" | "auth_expired" | "tls" | "protocol";

export interface BackoffDecision {
  attempt: number;
  delayMs: number;
  giveUp: boolean;
  reason: string;
}

export function classifyDisconnect(message: string): DisconnectKind {
  const lower = message.toLowerCase();
  if (lower.includes("401") || lower.includes("403") || lower.includes("unauthorized") || lower.includes("forbidden")) {
    return "auth_expired";
  }
  if (lower.includes("timed out") || lower.includes("timeout")) return "timeout";
  if (lower.includes("tls") || lower.includes("certificate") || lower.includes("handshake")) return "tls";
  if (lower.includes("mjpeg") || lower.includes("boundary") || lower.includes("content-type")) return "protocol";
  return "network";
}

export function nextBackoff(attempt: number, kind: DisconnectKind): BackoffDecision {
  if (kind === "auth_expired") {
    return { attempt, delayMs: 0, giveUp: true, reason: "授权过期，需重新配对后再重试" };
  }
  if (kind === "tls") {
    return { attempt, delayMs: 0, giveUp: true, reason: "证书校验失败，禁止自动重连直至重新核对指纹" };
  }
  const delayMs = 500 * 2 ** Math.min(attempt, 4);
  return {
    attempt,
    delayMs,
    giveUp: false,
    reason: kind === "timeout" ? "读超时，按指数退避重试" : kind === "protocol" ? "MJPEG 分帧异常，按指数退避重试" : "网络中断，按指数退避重试",
  };
}
