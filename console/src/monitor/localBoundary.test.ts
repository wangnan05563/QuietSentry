import { describe, expect, it } from "vitest";
import {
  LOCAL_BOUNDARY_POLICY,
  assertLocalDirectHost,
  assertLocalOnlyContent,
  findNonLocalUrls,
  isLocalDirectHost,
} from "./localBoundary";

describe("本地直连数据边界（NFR-PCM-S1）", () => {
  it("策略声明无云中继、无遥测、无账号、仅本地存储", () => {
    expect(LOCAL_BOUNDARY_POLICY).toEqual({
      cloudRelay: false,
      telemetry: false,
      accountRequired: false,
      storage: "local-only",
    });
  });

  it("允许局域网、环回、链路本地、CGNAT 与 mDNS 域名", () => {
    for (const host of [
      "127.0.0.1",
      "192.168.1.10",
      "10.0.0.5",
      "172.16.3.4",
      "172.31.255.1",
      "169.254.1.2",
      "100.64.0.10",
      "quietsentry-local.local",
      "localhost",
      "[::1]",
      "192.168.1.10:8443",
    ]) {
      expect(isLocalDirectHost(host), host).toBe(true);
    }
  });

  it("拒绝公网地址与云端域名", () => {
    for (const host of [
      "8.8.8.8",
      "172.32.0.1",
      "203.0.113.9",
      "api.example.com",
      "https://telemetry.example.com/v1",
      "",
    ]) {
      expect(isLocalDirectHost(host), host).toBe(false);
      expect(() => assertLocalDirectHost(host)).toThrow(/E_NON_LOCAL_HOST/);
    }
  });

  it("本地产物中若混入公网链接会被拦截", () => {
    expect(findNonLocalUrls({ logs: [{ msg: "ok https://192.168.1.2:8443/api/info" }] })).toEqual([]);
    expect(findNonLocalUrls({ logs: [{ msg: "upload to https://cloud.example.com/x" }] })).toEqual([
      "https://cloud.example.com/x",
    ]);
    expect(() => assertLocalOnlyContent({ url: "https://collector.example.com" })).toThrow(
      /E_NON_LOCAL_CONTENT/,
    );
    expect(() => assertLocalOnlyContent({ ok: true, host: "192.168.1.2" })).not.toThrow();
  });
});