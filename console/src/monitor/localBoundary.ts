/**
 * 本地直连数据边界（NFR-PCM-S1 / PRD §1.2 原则 2）。
 *
 * - 默认本地直连：无账号、无云中继、无遥测上报；
 * - 监控样本与日志仅落本机；
 * - 任何新增地址在进入监控链路前必须通过 `assertLocalDirectHost` 校验。
 */

export interface LocalBoundaryPolicy {
  cloudRelay: false;
  telemetry: false;
  accountRequired: false;
  storage: "local-only";
}

export const LOCAL_BOUNDARY_POLICY: LocalBoundaryPolicy = {
  cloudRelay: false,
  telemetry: false,
  accountRequired: false,
  storage: "local-only",
};

function parseIPv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

/** 私有/环回/链路本地/CGNAT（Tailscale 100.64/10）以及 .local / localhost。 */
export function isLocalDirectHost(rawHost: string): boolean {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "")
    .replace(/^\[|\]$/g, "");
  if (!host) return false;
  const hostname = host.split(":")[0];
  if (hostname === "localhost" || hostname === "0.0.0.0") return true;
  // IPv6 字面量含多个冒号，不能先按冒号截端口
  if (host.includes(":")) {
    const v6 = host.startsWith("[") ? host.slice(1, -1) : host;
    if (v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80:")) {
      return true;
    }
    // 回退：host 可能是 IPv4:port，继续走下面的 IPv4 判断
    if (hostname.includes(".") === false) return false;
  }
  if (hostname.endsWith(".local") || hostname.endsWith(".lan") || hostname.endsWith(".internal")) return true;
  if (hostname.includes(":") && (hostname.startsWith("fc") || hostname.startsWith("fd") || hostname.startsWith("fe80:"))) return true;
  const v4 = parseIPv4(hostname);
  if (!v4) return false;
  const [a, b] = v4;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function assertLocalDirectHost(host: string): string {
  const trimmed = host.trim();
  if (!isLocalDirectHost(trimmed)) {
    throw new Error(`E_NON_LOCAL_HOST：监控数据边界仅允许局域网/本机直连地址，已拒绝 ${trimmed || "(空)"}`);
  }
  return trimmed;
}

const URL_PATTERN = /https?:\/\/[^\s"'<>)]+/gi;

/** 递归检查将要写入本地样本/日志/导出包的对象中不含公网 URL（防止误把遥测地址写进产物）。 */
export function findNonLocalUrls(value: unknown, depth = 0): string[] {
  if (depth > 6 || value == null) return [];
  if (typeof value === "string") {
    const hits = value.match(URL_PATTERN) ?? [];
    return hits.filter((url) => {
      try {
        return !isLocalDirectHost(new URL(url).host);
      } catch {
        return false;
      }
    });
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => findNonLocalUrls(item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((item) =>
      findNonLocalUrls(item, depth + 1),
    );
  }
  return [];
}

export function assertLocalOnlyContent(value: unknown): void {
  const offenders = findNonLocalUrls(value);
  if (offenders.length > 0) {
    throw new Error(`E_NON_LOCAL_CONTENT：本地产物中检测到公网地址 ${offenders[0]}`);
  }
}