import { describe, expect, it } from "vitest";
import { classifyDisconnect, classifyHttpStatus, nextBackoff } from "./reconnectStore";

describe("T06716 断流退避", () => {
  it("0.5s 起指数退避，封顶 8s", () => {
    const values = [0, 1, 2, 3, 4, 5, 6].map((attempt) => nextBackoff(attempt, "network").delayMs);
    expect(values).toEqual([500, 1000, 2000, 4000, 8000, 8000, 8000]);
  });

  it("认证和证书失败不盲目重连", () => {
    expect(nextBackoff(1, "auth_expired").giveUp).toBe(true);
    expect(nextBackoff(1, "tls").giveUp).toBe(true);
    expect(nextBackoff(1, "timeout").giveUp).toBe(false);
  });

  it("错误分类覆盖常见断流", () => {
    expect(classifyDisconnect("HTTP 401")).toBe("auth_expired");
    expect(classifyDisconnect("read timed out")).toBe("timeout");
    expect(classifyDisconnect("TLS handshake failed")).toBe("tls");
    expect(classifyDisconnect("bad MJPEG boundary")).toBe("protocol");
    expect(classifyDisconnect("connection reset")).toBe("network");
  });

  it("401 与 403 拆分：403 业务拒绝（owner_required）不停连不重配", () => {
    expect(classifyDisconnect("HTTP 401 Unauthorized")).toBe("auth_expired");
    expect(classifyDisconnect("HTTP 403 owner_required")).toBe("forbidden");
    expect(classifyDisconnect("403 forbidden")).toBe("forbidden");
    expect(nextBackoff(1, "auth_expired").giveUp).toBe(true);
    const forbidden = nextBackoff(2, "forbidden");
    expect(forbidden.giveUp).toBe(false);
    expect(forbidden.delayMs).toBe(2000);
    expect(forbidden.reason).toContain("不触发停连");
  });

  it("按 HTTP 状态码给出统一处置", () => {
    expect(classifyHttpStatus(401)).toMatchObject({
      kind: "auth_expired",
      stopReconnect: true,
      clearSession: true,
      errorCode: "E_AUTH_EXPIRED",
    });
    expect(classifyHttpStatus(403)).toMatchObject({
      kind: "forbidden",
      stopReconnect: false,
      clearSession: false,
      errorCode: "E_PERMISSION_DENIED",
    });
    expect(classifyHttpStatus(429)).toMatchObject({ kind: "forbidden", errorCode: "E_TOO_MANY_REQUESTS" });
    expect(classifyHttpStatus(409)).toMatchObject({ kind: "forbidden", errorCode: "E_CONFLICT" });
    expect(classifyHttpStatus(500)).toMatchObject({ kind: "network", stopReconnect: false });
  });
});
