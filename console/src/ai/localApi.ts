import type { KeyValueStorage } from "./persistence";

/**
 * AI-FR-14 只读本地 API / 插件核心（T09077）。
 *
 * 设计边界：
 * - 默认关闭；开启必须显式确认；关闭即撤销全部 token。
 * - 仅允许局域网/回环/自组网地址（含 Tailscale 100.64/10 与私有 IPv6）。
 * - 只接受 GET 只读请求；任何写方法或写路径一律 403，不提供 shell/文件系统/原始帧下载。
 * - token 仅保存 SHA-256 哈希，明文只在生成时返回一次；支持按 id/指纹撤销与一键撤销。
 * - 每 token 独立令牌桶限流（60 次/分钟，突发 10）；超限 429 并带 Retry-After。
 * - 所有调用写审计（时间、指纹、方法、路径、状态码、耗时、原因），不记明文 token 与原图。
 */

export const LOCAL_API_STORAGE_KEY = "quietsentry.ai.localApi.v1";
export const LOCAL_API_DEFAULT_PORT = 8787;
export const LOCAL_API_RATE_LIMIT_PER_MIN = 60;
export const LOCAL_API_RATE_BURST = 10;
export const LOCAL_API_AUDIT_LIMIT = 500;

export type LocalApiRole = "readonly" | "owner";

export interface LocalApiConfig {
  enabled: boolean;
  port: number;
  /** 该 P2 只读实现不开放写操作；保留字段用于显式表达边界。 */
  writeEnabled: false;
}

export interface LocalApiTokenRecord {
  id: string;
  label: string;
  role: LocalApiRole;
  /** SHA-256 十六进制哈希，绝不返回给 UI/API/审计。 */
  hash: string;
  /** token 指纹：哈希前 12 位，仅用于展示与审计。 */
  fingerprint: string;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
  requestCount: number;
}

export interface LocalApiTokenView {
  id: string;
  label: string;
  role: LocalApiRole;
  fingerprint: string;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
  requestCount: number;
}

export interface LocalApiAuditEntry {
  id: string;
  at: number;
  tokenFingerprint: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  reason?: string;
}

export interface LocalApiSnapshot {
  config: LocalApiConfig;
  tokens: LocalApiTokenView[];
  audit: LocalApiAuditEntry[];
}

export interface LocalApiRequest {
  method: string;
  path: string;
  headers?: Record<string, string | undefined>;
  token?: string;
  /** TCP 对端地址（推荐由宿主 HTTP 服务传入）；未提供时回退解析 forwarded/remote 字段。 */
  remoteAddress?: string;
  /** Host 头（用于校验请求是否来自局域网/自组网主机名）。 */
  host?: string;
  now?: number;
}

export interface LocalApiResources {
  events: unknown[];
  observations: unknown[];
  scenes: unknown[];
  devices: unknown[];
}

export interface LocalApiResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface PersistedState {
  config: LocalApiConfig;
  tokens: LocalApiTokenRecord[];
  audit: LocalApiAuditEntry[];
}

interface RateBucket {
  tokens: number;
  updatedAt: number;
}

function defaultConfig(): LocalApiConfig {
  return { enabled: false, port: LOCAL_API_DEFAULT_PORT, writeEnabled: false };
}

function normalizeSnapshot(raw: unknown): PersistedState {
  const base: PersistedState = { config: defaultConfig(), tokens: [], audit: [] };
  if (!raw || typeof raw !== "object") return base;
  const source = raw as Partial<PersistedState>;
  if (source.config && typeof source.config === "object") {
    const config = source.config as Partial<LocalApiConfig>;
    const port = Number(config.port);
    base.config = {
      enabled: config.enabled === true,
      port: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.floor(port) : LOCAL_API_DEFAULT_PORT,
      writeEnabled: false,
    };
  }
  if (Array.isArray(source.tokens)) {
    base.tokens = source.tokens
      .filter((item): item is LocalApiTokenRecord => Boolean(item && typeof item === "object"))
      .filter((item) => typeof item.id === "string" && typeof item.hash === "string")
      .map((item) => ({
        id: item.id,
        label: typeof item.label === "string" ? item.label : "本地 API token",
        role: item.role === "owner" ? "owner" : "readonly",
        hash: item.hash,
        fingerprint: typeof item.fingerprint === "string" ? item.fingerprint : item.hash.slice(0, 12),
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        lastUsedAt: Number.isFinite(item.lastUsedAt) ? item.lastUsedAt : undefined,
        revokedAt: Number.isFinite(item.revokedAt) ? item.revokedAt : undefined,
        requestCount: Number.isFinite(item.requestCount) ? item.requestCount : 0,
      }));
  }
  if (Array.isArray(source.audit)) {
    base.audit = source.audit
      .filter((item): item is LocalApiAuditEntry => Boolean(item && typeof item === "object"))
      .slice(-LOCAL_API_AUDIT_LIMIT);
  }
  return base;
}

function toView(record: LocalApiTokenRecord): LocalApiTokenView {
  const { hash: _hash, ...view } = record;
  return view;
}

function byteToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return byteToHex(new Uint8Array(digest));
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return byteToHex(bytes);
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (nums.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) return null;
  return nums;
}

/** 允许：回环、RFC1918 私网、链路本地、CGNAT/Tailscale 100.64/10、常见内网主机名。公网地址一律拒绝。 */
export function isLanHost(host: string | undefined | null): boolean {
  if (!host) return false;
  let value = host.trim().toLowerCase();
  if (!value) return false;
  if (value.startsWith("[")) value = value.slice(1, value.indexOf("]") > -1 ? value.indexOf("]") : value.length);
  // 去掉端口（仅单个冒号的 IPv4/hostname；IPv6 有多个冒号，不误切）
  const firstColon = value.indexOf(":");
  const lastColon = value.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon && /^\d+$/.test(value.slice(lastColon + 1))) {
    value = value.slice(0, lastColon);
  }
  if (value.endsWith(".")) value = value.slice(0, -1);
  if (value === "localhost" || value === "::1" || value === "0:0:0:0:0:0:0:1") return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const ip = mapped ? mapped[1] : value;
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 0 && b === 0)
    );
  }
  if (value.includes(":")) {
    // 私有/链路本地 IPv6：fc00::/7（fc/fd）、fe80::/10（fe8-fe b）
    if (/^f[cd][0-9a-f]{0,2}:/.test(value) || /^fe[89ab][0-9a-f]?:/.test(value)) return true;
    return false;
  }
  // 单标签内网主机名或多播 DNS / 自组网域
  return (
    !value.includes(".") ||
    value.endsWith(".local") ||
    value.endsWith(".lan") ||
    value.endsWith(".home") ||
    value.endsWith(".internal") ||
    value.endsWith(".ts.net")
  );
}

function headerValue(headers: Record<string, string | undefined> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

function extractToken(request: LocalApiRequest): string | undefined {
  if (request.token) return request.token.trim();
  const authorization = headerValue(request.headers, "authorization");
  if (authorization) {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  const header = headerValue(request.headers, "x-api-token");
  return header?.trim();
}

const BLOCKED_KEY = /(path|file|snapshot|clip|token|secret|password|authorization|cookie|^ref$|rawdata|dataurl)/i;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (/^[a-zA-Z]:\\/.test(value) || value.startsWith("file://")) return "[redacted]";
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, depth + 1)).filter((item) => item !== undefined);
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEY.test(key)) continue;
      const clean = sanitizeValue(item, depth + 1);
      if (clean !== undefined) result[key] = clean;
    }
    return result;
  }
  return undefined;
}

function sanitizeEvent(event: unknown): Record<string, unknown> {
  const source = (event && typeof event === "object" ? event : {}) as Record<string, unknown>;
  const allowed = [
    "eventId",
    "deviceId",
    "type",
    "occurredAt",
    "confidence",
    "label",
    "zoneGrid",
    "frameHash",
    "priority",
  ];
  const out: Record<string, unknown> = {};
  for (const key of allowed) if (source[key] !== undefined) out[key] = sanitizeValue(source[key]);
  return out;
}

function sanitizeObservation(observation: unknown): Record<string, unknown> {
  const source = (observation && typeof observation === "object" ? observation : {}) as Record<string, unknown>;
  const allowed = [
    "id",
    "eventId",
    "sceneId",
    "sceneVersion",
    "modelId",
    "summary",
    "subject",
    "action",
    "risk",
    "uncertainReason",
    "schemaVersion",
    "labels",
    "confidence",
    "severity",
    "state",
    "uncertain",
    "boxes",
    "latencyMs",
    "costCny",
    "createdAt",
    "flags",
  ];
  const out: Record<string, unknown> = {};
  for (const key of allowed) if (source[key] !== undefined) out[key] = sanitizeValue(source[key]);
  out.evidenceFrames = Array.isArray(source.evidenceFrames)
    ? source.evidenceFrames.map((frame, index) => {
        const item = (frame && typeof frame === "object" ? frame : {}) as Record<string, unknown>;
        // 只给引用标识，不暴露本地路径；真实图片需走既有受权快照接口。
        return {
          index: item.index ?? index,
          atMs: item.atMs,
          purpose: item.purpose,
          hash: item.hash,
          evidenceRef: `evidence://${String(source.id ?? "unknown")}/${String(item.hash ?? index)}`,
        };
      })
    : [];
  return out;
}

function sanitizeScene(scene: unknown): Record<string, unknown> {
  return (sanitizeValue(scene) as Record<string, unknown>) ?? {};
}

function sanitizeDevice(device: unknown): Record<string, unknown> {
  const source = (device && typeof device === "object" ? device : {}) as Record<string, unknown>;
  const allowed = [
    "id",
    "name",
    "kind",
    "platform",
    "status",
    "online",
    "state",
    "lastSeenAt",
    "lastError",
    "lastErrorCode",
  ];
  const out: Record<string, unknown> = {};
  for (const key of allowed) if (source[key] !== undefined) out[key] = sanitizeValue(source[key]);
  return out;
}

function numberParam(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function clampLimit(params: URLSearchParams, fallback = 50, max = 200): number {
  const value = numberParam(params, "limit");
  if (value === undefined) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): LocalApiResponse {
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
    body,
  };
}

export class LocalReadonlyApi {
  private storage?: KeyValueStorage;
  private state: PersistedState;
  private buckets = new Map<string, RateBucket>();

  constructor(options: { storage?: KeyValueStorage; state?: unknown } = {}) {
    this.storage = options.storage;
    this.state = this.load(options.state);
  }

  private load(injected?: unknown): PersistedState {
    if (injected !== undefined) return normalizeSnapshot(injected);
    if (!this.storage) return { config: defaultConfig(), tokens: [], audit: [] };
    try {
      const raw = this.storage.getItem(LOCAL_API_STORAGE_KEY);
      return normalizeSnapshot(raw ? JSON.parse(raw) : null);
    } catch {
      return { config: defaultConfig(), tokens: [], audit: [] };
    }
  }

  private persist(): void {
    if (!this.storage) return;
    this.storage.setItem(LOCAL_API_STORAGE_KEY, JSON.stringify(this.state));
  }

  snapshot(): LocalApiSnapshot {
    return {
      config: { ...this.state.config },
      tokens: this.state.tokens.map(toView),
      audit: this.state.audit.map((entry) => ({ ...entry })),
    };
  }

  /** 开启需显式 confirmed；关闭立即撤销全部 token（旧 token 永久失效）。 */
  setEnabled(enabled: boolean, options: { confirmed?: boolean; port?: number; now?: number } = {}): LocalApiSnapshot {
    const now = options.now ?? Date.now();
    if (enabled) {
      if (!options.confirmed) throw new Error("开启本地 API 需要二次确认");
      this.state.config = {
        enabled: true,
        port:
          options.port !== undefined && Number.isFinite(options.port) && options.port >= 1024 && options.port <= 65535
            ? Math.floor(options.port)
            : this.state.config.port,
        writeEnabled: false,
      };
    } else {
      this.state.config = { ...this.state.config, enabled: false, writeEnabled: false };
      for (const token of this.state.tokens) {
        if (token.revokedAt === undefined) token.revokedAt = now;
      }
      this.buckets.clear();
    }
    this.persist();
    return this.snapshot();
  }

  /** 生成 token：明文仅此一次返回；持久化只保存 SHA-256 哈希与指纹。 */
  async issueToken(
    label: string,
    options: { role?: LocalApiRole; now?: number } = {},
  ): Promise<{ token: string; record: LocalApiTokenView }> {
    if (!this.state.config.enabled) throw new Error("本地 API 未开启，不能生成 token");
    const now = options.now ?? Date.now();
    const token = `qs_lr_${randomHex(24)}`;
    const hash = await sha256Hex(token);
    const record: LocalApiTokenRecord = {
      id: `tok_${randomHex(8)}`,
      label: label.trim() || "本地 API token",
      role: options.role === "owner" ? "owner" : "readonly",
      hash,
      fingerprint: hash.slice(0, 12),
      createdAt: now,
      requestCount: 0,
    };
    this.state.tokens.push(record);
    this.persist();
    return { token, record: toView(record) };
  }

  revokeToken(idOrFingerprint: string, now = Date.now()): boolean {
    const token = this.state.tokens.find(
      (item) => item.id === idOrFingerprint || item.fingerprint === idOrFingerprint,
    );
    if (!token) return false;
    if (token.revokedAt === undefined) token.revokedAt = now;
    this.buckets.delete(token.id);
    this.persist();
    return true;
  }

  revokeAll(now = Date.now()): number {
    let count = 0;
    for (const token of this.state.tokens) {
      if (token.revokedAt === undefined) {
        token.revokedAt = now;
        count += 1;
      }
    }
    this.buckets.clear();
    this.persist();
    return count;
  }

  clearAudit(): void {
    this.state.audit = [];
    this.persist();
  }

  private consumeRate(token: LocalApiTokenRecord, now: number): { ok: boolean; retryAfterSec?: number } {
    const bucket = this.buckets.get(token.id) ?? { tokens: LOCAL_API_RATE_BURST, updatedAt: now };
    const elapsedSec = Math.max(0, (now - bucket.updatedAt) / 1000);
    bucket.tokens = Math.min(
      LOCAL_API_RATE_BURST,
      bucket.tokens + (elapsedSec * LOCAL_API_RATE_LIMIT_PER_MIN) / 60,
    );
    bucket.updatedAt = now;
    if (bucket.tokens < 1) {
      this.buckets.set(token.id, bucket);
      const retryAfterSec = Math.max(1, Math.ceil((1 - bucket.tokens) / (LOCAL_API_RATE_LIMIT_PER_MIN / 60)));
      return { ok: false, retryAfterSec };
    }
    bucket.tokens -= 1;
    this.buckets.set(token.id, bucket);
    return { ok: true };
  }

  private recordAudit(entry: Omit<LocalApiAuditEntry, "id">): void {
    this.state.audit.push({ id: `aud_${randomHex(6)}`, ...entry });
    if (this.state.audit.length > LOCAL_API_AUDIT_LIMIT) {
      this.state.audit = this.state.audit.slice(-LOCAL_API_AUDIT_LIMIT);
    }
    this.persist();
  }

  async handle(request: LocalApiRequest, resources: LocalApiResources): Promise<LocalApiResponse> {
    const now = request.now ?? Date.now();
    const method = (request.method || "GET").toUpperCase();
    const rawPath = (request.path || "/").trim();
    const fullPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const pathname = fullPath.split("?")[0];
    const params = new URLSearchParams(fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "");
    let token: LocalApiTokenRecord | undefined;
    let tokenFingerprint = "none";
    let response: LocalApiResponse;
    let reason: string | undefined;

    if (!this.state.config.enabled) {
      response = jsonResponse(403, { error: { code: "api_disabled", message: "本地只读 API 默认关闭" } });
      reason = "api_disabled";
    } else {
      const host = request.host ?? headerValue(request.headers, "host");
      const remote = request.remoteAddress ?? headerValue(request.headers, "x-forwarded-for")?.split(",")[0]?.trim();
      if (!isLanHost(remote) || (host !== undefined && !isLanHost(host))) {
        response = jsonResponse(403, { error: { code: "forbidden_network", message: "仅允许局域网/自组网访问" } });
        reason = "forbidden_network";
      } else {
        const rawToken = extractToken(request);
        if (!rawToken) {
          response = jsonResponse(401, { error: { code: "unauthorized", message: "缺少 API token" } });
          reason = "missing_token";
        } else {
          const hash = await sha256Hex(rawToken);
          token = this.state.tokens.find((item) => item.hash === hash && item.revokedAt === undefined);
          if (!token) {
            response = jsonResponse(401, { error: { code: "unauthorized", message: "token 无效或已撤销" } });
            reason = "invalid_or_revoked_token";
          } else {
            tokenFingerprint = token.fingerprint;
            const rate = this.consumeRate(token, now);
            if (!rate.ok) {
              response = jsonResponse(
                429,
                { error: { code: "rate_limited", message: "请求过于频繁" } },
                { "retry-after": String(rate.retryAfterSec ?? 1) },
              );
              reason = "rate_limited";
            } else if (method !== "GET" && method !== "HEAD") {
              response = jsonResponse(403, {
                error: { code: "write_forbidden", message: "只读 API 不支持写操作；如需写能力须单独授权" },
              });
              reason = "write_forbidden";
            } else {
              token.lastUsedAt = now;
              token.requestCount += 1;
              response = this.route(pathname, params, token, resources);
              if (response.status >= 400) reason = String((response.body as { error?: { code?: string } })?.error?.code ?? "");
              this.persist();
            }
          }
        }
      }
    }

    if (method === "HEAD" && response.status < 400) {
      response = { status: response.status, headers: response.headers, body: null };
    }
    this.recordAudit({
      at: now,
      tokenFingerprint,
      method,
      path: pathname,
      status: response.status,
      durationMs: 0,
      ...(reason ? { reason } : {}),
    });
    return response;
  }

  private route(
    pathname: string,
    params: URLSearchParams,
    token: LocalApiTokenRecord,
    resources: LocalApiResources,
  ): LocalApiResponse {
    const limit = clampLimit(params);
    if (pathname === "/api/ai/events") {
      const since = numberParam(params, "since");
      const until = numberParam(params, "until");
      const type = params.get("type");
      const deviceId = params.get("deviceId");
      const events = (resources.events ?? [])
        .filter((item) => {
          const event = item as Record<string, unknown>;
          if (typeof event.occurredAt === "number") {
            if (since !== undefined && event.occurredAt < since) return false;
            if (until !== undefined && event.occurredAt > until) return false;
          }
          if (type && event.type !== type) return false;
          if (deviceId && event.deviceId !== deviceId) return false;
          return true;
        })
        .slice(-limit)
        .map(sanitizeEvent);
      return jsonResponse(200, { data: events, count: events.length });
    }
    if (pathname === "/api/ai/observations") {
      const sceneId = params.get("sceneId");
      const eventId = params.get("eventId");
      const observations = (resources.observations ?? [])
        .filter((item) => {
          const observation = item as Record<string, unknown>;
          if (sceneId && observation.sceneId !== sceneId) return false;
          if (eventId && observation.eventId !== eventId) return false;
          return true;
        })
        .slice(-limit)
        .map(sanitizeObservation);
      return jsonResponse(200, { data: observations, count: observations.length });
    }
    if (pathname === "/api/ai/scenes") {
      const enabled = params.get("enabled");
      const scenes = (resources.scenes ?? [])
        .filter((item) => {
          if (enabled === null) return true;
          const flag = (item as Record<string, unknown>).enabled === true;
          return enabled === "true" ? flag : !flag;
        })
        .slice(0, limit)
        .map(sanitizeScene);
      return jsonResponse(200, { data: scenes, count: scenes.length });
    }
    if (pathname === "/api/ai/devices") {
      const status = params.get("status");
      const devices = (resources.devices ?? [])
        .filter((item) => !status || (item as Record<string, unknown>).status === status)
        .slice(0, limit)
        .map(sanitizeDevice);
      return jsonResponse(200, { data: devices, count: devices.length });
    }
    if (pathname === "/api/ai/audit") {
      const audit =
        token.role === "owner"
          ? this.state.audit
          : this.state.audit.filter((entry) => entry.tokenFingerprint === token.fingerprint);
      return jsonResponse(200, { data: audit.slice(-limit).map((entry) => ({ ...entry })), count: Math.min(limit, audit.length) });
    }
    return jsonResponse(404, { error: { code: "not_found", message: "未知的只读资源路径" } });
  }
}

/** 插件/Webhook 适配：只输出结构化摘要与证据引用标识，不携带本地路径/图片数据。 */
export function buildWebhookPayload(observation: Record<string, unknown>, event?: Record<string, unknown>): Record<string, unknown> {
  const clean = sanitizeObservation(observation);
  return {
    type: "quietsentry.observation",
    observationId: clean.id,
    eventId: clean.eventId,
    sceneId: clean.sceneId,
    summary: clean.summary,
    labels: clean.labels,
    confidence: clean.confidence,
    severity: clean.severity,
    state: clean.state,
    uncertain: clean.uncertain,
    observedAt: clean.createdAt,
    evidenceRefs: Array.isArray(clean.evidenceFrames)
      ? clean.evidenceFrames.map((frame) => (frame as Record<string, unknown>).evidenceRef)
      : [],
    ...(event
      ? {
          event: {
            type: event.type,
            deviceId: event.deviceId,
            occurredAt: event.occurredAt,
            confidence: event.confidence,
          },
        }
      : {}),
  };
}

/** Home Assistant REST sensor 示例使用的只读接口清单。 */
export function localApiDocs(baseUrl = `http://127.0.0.1:${LOCAL_API_DEFAULT_PORT}`): string {
  return [
    "QuietSentry 只读本地 API（默认关闭，仅局域网/自组网）",
    `Base URL: ${baseUrl}`,
    "认证: Authorization: Bearer <token>（或 X-API-Token）",
    "只读端点:",
    "- GET /api/ai/events?type=human&deviceId=...&since=...&until=...&limit=50",
    "- GET /api/ai/observations?sceneId=...&eventId=...&limit=50",
    "- GET /api/ai/scenes?enabled=true&limit=50",
    "- GET /api/ai/devices?status=online&limit=50",
    "- GET /api/ai/audit?limit=50（readonly 仅看本 token，owner 可看全量）",
    "限制: 只接受 GET/HEAD；写请求返回 403；每 token 60 次/分钟，突发 10，超限 429；不支持 shell/文件系统/原始帧路径。",
    "Home Assistant 示例:",
    "rest:",
    "  - resource: " + baseUrl + "/api/ai/observations?limit=1",
    "    headers:",
    "      Authorization: Bearer <token>",
    "    sensor:",
    "      - name: QuietSentry 最近 AI 观察",
    "        value_template: \"{{ value_json.data[0].summary if value_json.data else '暂无观察' }}\"",
  ].join("\n");
}