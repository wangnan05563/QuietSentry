import { describe, expect, it } from "vitest";
import { classifyDisconnect, nextBackoff } from "./reconnectStore";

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
});
