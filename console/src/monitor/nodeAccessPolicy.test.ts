import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  createPairCodeGuard,
  evaluateNodeAccess,
  sha256Hex,
} from "./nodeAccessPolicy";

describe("nodeAccessPolicy 节点访问策略（NFR-PCM-S8）", () => {
  it("HTTP 端口只开放 /api/info，其余一律 403 https_required", () => {
    expect(evaluateNodeAccess({ port: "http", path: "/api/info" })).toEqual({ allowed: true, status: 200 });
    for (const path of ["/api/pair", "/api/status", "/api/live", "/api/snapshot", "/api/status?x=1"]) {
      expect(evaluateNodeAccess({ port: "http", path })).toMatchObject({ allowed: false, status: 403, error: "https_required" });
    }
  });

  it("HTTPS 端口：/api/info 与 /api/pair 免令牌，敏感接口缺令牌 401 unauthorized", () => {
    expect(evaluateNodeAccess({ port: "https", path: "/api/info" }).allowed).toBe(true);
    expect(evaluateNodeAccess({ port: "https", path: "/api/pair" }).allowed).toBe(true);
    expect(evaluateNodeAccess({ port: "https", path: "/api/live" })).toMatchObject({ allowed: false, status: 401, error: "unauthorized" });
    expect(evaluateNodeAccess({ port: "https", path: "/api/live", hasValidToken: true }).allowed).toBe(true);
  });

  it("配对码一次性使用、5 分钟过期", () => {
    let clock = 1_000_000;
    const guard = createPairCodeGuard({ now: () => clock });
    guard.issue("123456");
    expect(guard.attempt({ code: "123456", publicKey: "PK" })).toEqual({ ok: true, consumed: true });
    // 用过的码再次提交视为错码
    expect(guard.attempt({ code: "123456", publicKey: "PK" })).toMatchObject({ ok: false, error: "invalid_code" });

    guard.issue("654321");
    clock += 300_001;
    expect(guard.attempt({ code: "654321", publicKey: "PK" })).toMatchObject({ ok: false, error: "invalid_code" });
  });

  it("同一配对码连续失败 5 次进入 30 s 冷却（403 pair_locked + retryAfterSec），冷却期正确码也拒绝", () => {
    let clock = 5_000_000;
    const guard = createPairCodeGuard({ now: () => clock });
    guard.issue("111111");
    for (let i = 0; i < 4; i += 1) {
      expect(guard.attempt({ code: "000000", publicKey: "PK" })).toMatchObject({ ok: false, status: 403, error: "invalid_code" });
    }
    const locked = guard.attempt({ code: "000000", publicKey: "PK" });
    expect(locked).toMatchObject({ ok: false, status: 403, error: "pair_locked", retryAfterSec: 30 });
    expect(guard.lockRemainingMs()).toBe(30_000);

    // 冷却期内即使正确码也返回 pair_locked
    expect(guard.attempt({ code: "111111", publicKey: "PK" })).toMatchObject({ ok: false, error: "pair_locked", retryAfterSec: 30 });

    clock += 30_000;
    expect(guard.lockRemainingMs()).toBe(0);
    expect(guard.attempt({ code: "111111", publicKey: "PK" })).toEqual({ ok: true, consumed: true });
  });

  it("recoveryCode 一律 403 invalid_recovery、invite 一律 403 invalid_invite、缺公钥 400", () => {
    const guard = createPairCodeGuard();
    guard.issue("222222");
    expect(guard.attempt({ code: "222222", publicKey: "PK", recoveryCode: "222222" })).toMatchObject({ status: 403, error: "invalid_recovery" });
    expect(guard.attempt({ code: "222222", publicKey: "PK", invite: "INV" })).toMatchObject({ status: 403, error: "invalid_invite" });
    expect(guard.attempt({ code: "222222" })).toMatchObject({ status: 400, error: "missing_public_key" });
    // 被拒请求不消耗配对码
    expect(guard.attempt({ code: "222222", publicKey: "PK" })).toEqual({ ok: true, consumed: true });
  });

  it("令牌摘要：SHA-256 十六进制 64 位，常量时间比对", async () => {
    const digest = await sha256Hex("token-abc");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex("token-abc")).toBe(digest);
    expect(await sha256Hex("token-abd")).not.toBe(digest);

    expect(constantTimeEqual(digest, digest)).toBe(true);
    expect(constantTimeEqual(digest, digest.slice(0, 63) + "0")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});