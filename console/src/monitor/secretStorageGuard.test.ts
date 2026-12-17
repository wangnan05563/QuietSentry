import { describe, expect, it } from "vitest";
import { assertNoPlaintextSecrets, findForbiddenSecretKeys, scanPlaintextSecrets, toPersistedDeviceRecord } from "./secretStorageGuard";

describe("令牌安全存储边界（NFR-PCM-S3）", () => {
  it("持久化设备记录仅保留白名单字段，剥离令牌/配对码", () => {
    const record = toPersistedDeviceRecord({
      id: 1,
      name: "Android 摄像头 192.168.1.20",
      host: "192.168.1.20",
      port: 8443,
      role: "Owner",
      stream: "auto",
      fingerprint: "ab".repeat(32),
      thermal: { level: 1 },
      battery: 80,
      real: true,
      // 运行时对象若被误塞敏感字段，必须被剥离
      ...({ token: "secret-token-value", pairCode: "123456" } as object),
    });
    expect(record).toMatchObject({ id: 1, host: "192.168.1.20", port: 8443, role: "Owner" });
    expect(record).not.toHaveProperty("token");
    expect(record).not.toHaveProperty("pairCode");
    expect(scanPlaintextSecrets("localStorage", JSON.stringify(record))).toEqual([]);
  });

  it("扫描明文令牌 Beraer/赋值与配对码", () => {
    expect(scanPlaintextSecrets("log", "Authorization: Bearer abcdef12345678")).toContain("log:bearer-header");
    expect(scanPlaintextSecrets("sqlite", '{"token":"abcdef12345678"}')).not.toEqual([]);
    expect(scanPlaintextSecrets("log", "pairCode=482913")).toContain("log:pairing-code");
    expect(scanPlaintextSecrets("log", "普通日志：探测成功 rtt=32ms")).toEqual([]);
  });

  it("findForbiddenSecretKeys 递归定位敏感键", () => {
    const hits = findForbiddenSecretKeys({ a: [{ token: "x" }], pairingCode: "1" });
    expect(hits).toEqual(["$.a[0].token", "$.pairingCode"]);
  });

  it("assertNoPlaintextSecrets 命中即抛错阻断落盘", () => {
    expect(() => assertNoPlaintextSecrets("diagnostics", { entries: [{ token: "abcdef12345678" }] })).toThrow(/禁止落盘/);
    expect(() => assertNoPlaintextSecrets("diagnostics", { text: "Bearer abcdef12345678" })).toThrow(/禁止落盘/);
    expect(() => assertNoPlaintextSecrets("diagnostics", { text: "状态：在线，心跳 3s 前" })).not.toThrow();
  });
});