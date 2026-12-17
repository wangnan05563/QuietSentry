export type DisconnectKind = "network" | "timeout" | "auth_expired" | "forbidden" | "tls" | "protocol";

export interface BackoffDecision {
  attempt: number;
  delayMs: number;
  giveUp: boolean;
  reason: string;
}

/**
 * 断连原因分类（PRD §6.1 / NFR-PCM-S5）：
 * - HTTP 401 / unauthorized → auth_expired：立即停连、不自动重试，需重新配对；
 * - HTTP 403 / forbidden / owner_required → forbidden：业务拒绝（如权限不足），
 *   不清除令牌、不停自动重连，只提示权限不足并沿用退避；
 * - TLS/证书 → tls：停止自动重连直至重新核对指纹。
 */
export function classifyDisconnect(message: string): DisconnectKind {
  const lower = message.toLowerCase();
  if (lower.includes("401") || lower.includes("unauthorized")) {
    return "auth_expired";
  }
  if (
    lower.includes("403") ||
    lower.includes("forbidden") ||
    lower.includes("owner_required") ||
    lower.includes("permission_denied") ||
    lower.includes("member_not_allowed")
  ) {
    return "forbidden";
  }
  if (lower.includes("pinnedpubkey") || lower.includes("fingerprint mismatch") || lower.includes("certificate")) {
    return "tls";
  }
  if (lower.includes("timed out") || lower.includes("timeout")) return "timeout";
  if (lower.includes("tls") || lower.includes("handshake")) return "tls";
  if (lower.includes("mjpeg") || lower.includes("boundary") || lower.includes("content-type")) return "protocol";
  return "network";
}

export function nextBackoff(attempt: number, kind: DisconnectKind): BackoffDecision {
  if (kind === "auth_expired") {
    return { attempt, delayMs: 0, giveUp: true, reason: "授权过期（401），需重新配对后再重试" };
  }
  if (kind === "tls") {
    return { attempt, delayMs: 0, giveUp: true, reason: "证书校验失败，禁止自动重连直至重新核对指纹" };
  }
  const delayMs = Math.min(500 * 2 ** Math.min(attempt, 4), 8000);
  if (kind === "forbidden") {
    return {
      attempt,
      delayMs,
      giveUp: false,
      reason: "业务拒绝（403，如权限不足），不触发停连，按指数退避继续探测",
    };
  }
  return {
    attempt,
    delayMs,
    giveUp: false,
    reason: kind === "timeout" ? "读超时，按指数退避重试" : kind === "protocol" ? "MJPEG 分帧异常，按指数退避重试" : "网络中断，按指数退避重试",
  };
}

export interface HttpStatusDecision {
  kind: DisconnectKind;
  stopReconnect: boolean;
  clearSession: boolean;
  errorCode: string | null;
}

/** 按 HTTP 状态码给出统一处置，供轮询/拉流/事件共用。 */
export function classifyHttpStatus(status: number): HttpStatusDecision {
  if (status === 401) {
    return { kind: "auth_expired", stopReconnect: true, clearSession: true, errorCode: "E_AUTH_EXPIRED" };
  }
  if (status === 403) {
    return { kind: "forbidden", stopReconnect: false, clearSession: false, errorCode: "E_PERMISSION_DENIED" };
  }
  if (status === 429) {
    return { kind: "forbidden", stopReconnect: false, clearSession: false, errorCode: "E_TOO_MANY_REQUESTS" };
  }
  if (status === 409) {
    return { kind: "forbidden", stopReconnect: false, clearSession: false, errorCode: "E_CONFLICT" };
  }
  return { kind: "network", stopReconnect: false, clearSession: false, errorCode: null };
}