import type { AiModel, PrivacyPolicy } from "./types";

export type GatewayErrorCode =
  | "endpoint_blocked"
  | "no_model"
  | "budget"
  | "timeout"
  | "network"
  | "http"
  | "invalid_json"
  | "cancelled";

/** 网关错误：code 用于审计与降级判断，message 不含密钥/请求头。 */
export class GatewayError extends Error {
  constructor(readonly code: GatewayErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = "GatewayError";
  }
}

export interface RouteRequest {
  task: "verify" | "chat";
  policy: PrivacyPolicy;
  imageCount?: number;
  needsTools?: boolean;
  needsJson?: boolean;
  /** 云调用必须显式授权（PRD §10.3：上传前确认）。 */
  cloudAuthorized?: boolean;
}

export interface RouteResult {
  model: AiModel;
  reason: string;
}

export interface CompleteRequest {
  system: string;
  user: string;
  images?: string[];
  /** 要求模型输出 JSON（response_format）。 */
  json?: boolean;
}

export interface CompleteOptions {
  apiKey?: string;
  signal?: AbortSignal;
  timeoutMsOverride?: number;
  maxRetries?: number;
  /** 首次重试前的等待；之后按 2 倍退避。默认 250ms。 */
  retryDelayMs?: number;
}

export interface CompleteResult {
  modelId: string;
  text: string;
  json?: unknown;
  latencyMs: number;
  costCny: number;
  attempts: number;
}

const LOCAL_TIMEOUT_MS = 20_000;
const CLOUD_TIMEOUT_MS = 30_000;

/** 只重试可能瞬时恢复的错误；401/403/404 等 4xx 直接失败，避免重复无效调用。 */
function isRetryable(error: GatewayError): boolean {
  if (error.code === "timeout" || error.code === "network" || error.code === "invalid_json") return true;
  if (error.code !== "http") return false;
  if (error.status === undefined) return true;
  return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
}

/** 本机/局域网地址判断：仅这些地址允许承载 local 模型。 */
export function isLocalEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/** 端点合规：local 必须局域网，cloud 必须 HTTPS。 */
export function validateEndpoint(raw: string, privacy: "local" | "cloud"): { ok: boolean; reason?: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "端点不是合法 URL" };
  }
  if (privacy === "local") {
    return isLocalEndpoint(raw)
      ? { ok: true }
      : { ok: false, reason: "本地模型端点必须是 localhost 或局域网地址" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "云端模型必须使用 HTTPS" };
  return { ok: true };
}

function supports(model: AiModel, request: RouteRequest): boolean {
  const cap = model.capabilities;
  if (request.task === "verify") {
    if (model.kind !== "vlm" || !cap.vision) return false;
    if ((request.imageCount ?? 1) > cap.maxImages) return false;
  } else if (model.kind !== "llm") {
    return false;
  }
  if (request.needsTools && !cap.tools) return false;
  if (request.needsJson && !cap.jsonMode) return false;
  return true;
}

/** 按场景隐私策略与能力选模型；不满足时抛 no_model / endpoint_blocked。 */
export function routeModel(request: RouteRequest, models: AiModel[]): RouteResult {
  const enabled = models.filter((m) => m.enabled && supports(m, request));
  for (const model of enabled) {
    const check = validateEndpoint(model.baseUrl, model.privacy);
    if (!check.ok) throw new GatewayError("endpoint_blocked", `${model.id}: ${check.reason}`);
  }
  const local = enabled.filter((m) => m.privacy === "local");
  const cloud = enabled.filter((m) => m.privacy === "cloud");

  if (request.policy === "local_only") {
    if (!local.length) throw new GatewayError("no_model", "没有可用的本地模型（策略 local_only）");
    return { model: local[0], reason: "local_only" };
  }
  if (request.policy === "local_preferred") {
    if (local.length) return { model: local[0], reason: "local_preferred:local" };
    if (cloud.length && request.cloudAuthorized) return { model: cloud[0], reason: "local_preferred:cloud_fallback" };
    throw new GatewayError("no_model", "本地模型不可用，云调用未授权");
  }
  if (!request.cloudAuthorized) {
    throw new GatewayError("no_model", "cloud_allowed 但本次未授权云调用");
  }
  const pool = [...local, ...cloud].sort((a, b) => (a.pricePer1kCny ?? 0) - (b.pricePer1kCny ?? 0));
  if (!pool.length) throw new GatewayError("no_model", "没有可用模型");
  return { model: pool[0], reason: "cloud_allowed:cheapest" };
}

function estimateTokens(request: CompleteRequest): number {
  const chars = request.system.length + request.user.length;
  return Math.ceil(chars / 4) + (request.images?.length ?? 0) * 800;
}

function redact(message: string): string {
  return message
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
}

function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new GatewayError("invalid_json", "模型输出不是 JSON 对象");
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    throw new GatewayError("invalid_json", "模型输出 JSON 解析失败");
  }
}

export interface GatewayDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** 每次成功调用后回报用量（用于成本审计与预算刷新）。 */
  onUsage?: (modelId: string, costCny: number) => void;
}

/**
 * 模型网关：OpenAI 兼容端点；本地 20s / 云 30s 超时，失败重试 1 次。
 * 密钥只经参数传入，不落日志、不进错误信息。
 */
export class ModelGateway {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly models: AiModel[], private readonly deps: GatewayDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  listModels(): AiModel[] {
    return [...this.models];
  }

  route(request: RouteRequest): RouteResult {
    return routeModel(request, this.models);
  }

  async complete(model: AiModel, request: CompleteRequest, options: CompleteOptions = {}): Promise<CompleteResult> {
    const endpoint = validateEndpoint(model.baseUrl, model.privacy);
    if (!endpoint.ok) throw new GatewayError("endpoint_blocked", endpoint.reason ?? "端点不合规");

    const tokens = estimateTokens(request);
    const costCny = ((model.pricePer1kCny ?? 0) * tokens) / 1000;
    if (model.budget && model.budget.usedCny + costCny > model.budget.monthlyCny) {
      throw new GatewayError("budget", "本月 AI 预算已用尽，停止云调用");
    }

    const timeoutMs =
      options.timeoutMsOverride ?? (model.privacy === "local" ? LOCAL_TIMEOUT_MS : CLOUD_TIMEOUT_MS);
    const maxAttempts = 1 + (options.maxRetries ?? 1);
    const now = this.deps.now ?? Date.now;
    const started = now();
    let lastError: GatewayError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const text = await this.callOnce(model, request, options, timeoutMs);
        const json = request.json ? extractJson(text) : undefined;
        const result: CompleteResult = {
          modelId: model.id,
          text,
          json,
          latencyMs: now() - started,
          costCny,
          attempts: attempt,
        };
        if (model.budget) model.budget.usedCny += costCny;
        this.deps.onUsage?.(model.id, costCny);
        return result;
      } catch (error) {
        const gatewayError =
          error instanceof GatewayError ? error : new GatewayError("network", redact(String(error)));
        lastError = gatewayError;
        if (!isRetryable(gatewayError) || attempt === maxAttempts || options.signal?.aborted) break;
        const waitMs = Math.max(0, options.retryDelayMs ?? 250) * 2 ** (attempt - 1);
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
        if (options.signal?.aborted) break;
      }
    }
    throw lastError ?? new GatewayError("network", "模型调用失败");
  }

  private async callOnce(
    model: AiModel,
    request: CompleteRequest,
    options: CompleteOptions,
    timeoutMs: number,
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onOuterAbort, { once: true });

    try {
      const content: unknown[] = [{ type: "text", text: request.user }];
      for (const image of request.images ?? []) {
        content.push({ type: "image_url", image_url: { url: image } });
      }
      const response = await this.fetchImpl(`${model.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: model.model,
          temperature: 0.1,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content },
          ],
          ...(request.json ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new GatewayError("http", `模型端点返回 ${response.status}`, response.status);
      }
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const raw = payload.choices?.[0]?.message?.content;
      const text = Array.isArray(raw)
        ? raw.map((part) => (typeof part === "string" ? part : String((part as { text?: string }).text ?? ""))).join("")
        : typeof raw === "string"
          ? raw
          : "";
      if (!text.trim()) throw new GatewayError("invalid_json", "模型返回空内容");
      return text;
    } catch (error) {
      if (options.signal?.aborted) throw new GatewayError("cancelled", "调用已取消");
      if (error instanceof GatewayError) throw error;
      const name = (error as { name?: string }).name;
      if (name === "AbortError") throw new GatewayError("timeout", `模型调用超时（${timeoutMs}ms）`);
      throw new GatewayError("network", redact(error instanceof Error ? error.message : String(error)));
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}
