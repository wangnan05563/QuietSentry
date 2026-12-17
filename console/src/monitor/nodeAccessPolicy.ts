/**
 * PC 摄像头节点访问策略（PRD v1.2 §5.7.1 / §5.7.2 / §11.2 NFR-PCM-S8）。
 *
 * 口径：
 * - HTTP 端口只开放 `/api/info`，其余一律 403 `https_required`；
 * - HTTPS 端口上 `/api/info`、`/api/pair` 免令牌，其余敏感接口缺令牌 401 `unauthorized`；
 * - 配对码 6 位、5 分钟过期、一次性使用；同一码连续失败 5 次冷却 30 s（403 `pair_locked` + `retryAfterSec`）；
 * - `recoveryCode` 一律 403 `invalid_recovery` 且不清空授权；`invite` 一律 403 `invalid_invite`；
 * - 令牌只存 SHA-256 哈希、常量时间比对。
 */

import { CAM_PAIR_CODE_COOLDOWN_MS, CAM_PAIR_CODE_MAX_FAILS, CAM_PAIR_CODE_TTL_MS } from "./config";

export const NODE_HTTP_OPEN_PATH = "/api/info";
export const NODE_HTTPS_OPEN_PATHS = ["/api/info", "/api/pair"] as const;

export interface AccessDecision {
  allowed: boolean;
  status: 200 | 401 | 403;
  error?: "https_required" | "unauthorized";
}

/** 端口 + 路由 + 是否持有效令牌 → 放行/拒绝。 */
export function evaluateNodeAccess(input: { port: "http" | "https"; path: string; hasValidToken?: boolean }): AccessDecision {
  const path = input.path.split("?")[0];
  if (input.port === "http") {
    if (path === NODE_HTTP_OPEN_PATH) return { allowed: true, status: 200 };
    return { allowed: false, status: 403, error: "https_required" };
  }
  if ((NODE_HTTPS_OPEN_PATHS as readonly string[]).includes(path)) return { allowed: true, status: 200 };
  if (input.hasValidToken) return { allowed: true, status: 200 };
  return { allowed: false, status: 401, error: "unauthorized" };
}

export type PairAttemptResult =
  | { ok: true; consumed: true }
  | { ok: false; status: 400 | 403; error: "invalid_code" | "pair_locked" | "missing_code" | "invalid_recovery" | "invalid_invite" | "missing_public_key"; retryAfterSec?: number };

export interface PairCodeGuard {
  /** 本机生成/刷新配对码：5 分钟过期、一次性使用；新码重置失败计数。 */
  issue(code: string): void;
  /** 提交配对请求：先查冷却，再校验迁移规则（recoveryCode / invite / 缺字段 / 错码）。 */
  attempt(payload: { code?: string; publicKey?: string; recoveryCode?: string; invite?: string }): PairAttemptResult;
  /** 当前是否处于冷却（毫秒剩余，0 表示未冷却）。 */
  lockRemainingMs(): number;
  failStreak(): number;
}

export function createPairCodeGuard(options: { now?: () => number; ttlMs?: number; maxFails?: number; cooldownMs?: number } = {}): PairCodeGuard {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? CAM_PAIR_CODE_TTL_MS;
  const maxFails = options.maxFails ?? CAM_PAIR_CODE_MAX_FAILS;
  const cooldownMs = options.cooldownMs ?? CAM_PAIR_CODE_COOLDOWN_MS;

  let code: string | null = null;
  let expiresAt = 0;
  let fails = 0;
  let lockedUntil = 0;

  return {
    issue(nextCode) {
      code = nextCode;
      expiresAt = now() + ttlMs;
      fails = 0;
    },
    attempt(payload) {
      const t = now();
      // 冷却期优先：期间即使正确码也返回 pair_locked + retryAfterSec。
      if (lockedUntil > t) {
        return { ok: false, status: 403, error: "pair_locked", retryAfterSec: Math.ceil((lockedUntil - t) / 1000) };
      }
      // 恢复码 / 邀请在 P0 一律显式拒绝（不得 400 bad_json、不得清空授权）。
      if (payload.recoveryCode !== undefined && payload.recoveryCode !== null && payload.recoveryCode !== "") {
        return { ok: false, status: 403, error: "invalid_recovery" };
      }
      if (payload.invite !== undefined && payload.invite !== null && payload.invite !== "") {
        return { ok: false, status: 403, error: "invalid_invite" };
      }
      if (!payload.publicKey) return { ok: false, status: 400, error: "missing_public_key" };
      if (!payload.code) return { ok: false, status: 403, error: "missing_code" };

      const expired = code === null || t > expiresAt;
      if (!expired && payload.code === code) {
        code = null; // 一次性使用
        fails = 0;
        return { ok: true, consumed: true };
      }
      fails += 1;
      if (fails >= maxFails) {
        lockedUntil = t + cooldownMs;
        fails = 0;
        return { ok: false, status: 403, error: "pair_locked", retryAfterSec: Math.ceil(cooldownMs / 1000) };
      }
      return { ok: false, status: 403, error: "invalid_code" };
    },
    lockRemainingMs() {
      return Math.max(0, lockedUntil - now());
    },
    failStreak() {
      return fails;
    },
  };
}

/** 常量时间字符串比较（令牌哈希比对用，避免按字节提前返回）。 */
export function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** 令牌只存 SHA-256 哈希：审计/持久化层拿到的是 64 位十六进制摘要，而非明文。 */
export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}