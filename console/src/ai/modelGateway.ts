import type { AiModel, PrivacyPolicy } from "./types";
import { evaluateBudget, type AiBudgetConfig, type BudgetBlockedInfo, type BudgetScope } from "./budget";

export type GatewayErrorCode =
  | "endpoint_blocked"
  | "no_model"
  | "budget"
  | "timeout"
  | "network"
  | "http"
  | "http_client"
  | "unauthorized"
  | "invalid_json"
  | "cancelled";

/** 网关错误：code 用于审计与降级判断，message 不含密钥/请求头。 */
export class GatewayError extends Error {
  constructor(
    readonly code: GatewayErrorCode,
    message: string,
    readonly status?: number,
    /** 服务端 Retry-After 折算的毫秒数（仅 429/503 会带）。 */
    readonly retryAfterMs?: number,
    /** 失败归属的模型标识（预算/端点/调用错误会带上，供健康统计）。 */
    public modelId?: string,
    /** 预算拦截范围（daily/monthly）。 */
    readonly budgetScope?: BudgetScope,
  ) {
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
  /** 整次调用（含全部重试与退避）的总预算；缺省为 单次超时 × 尝试次数。 */
  deadlineMs?: number;
}

export interface CompleteResult {
  modelId: string;
  text: string;
  json?: unknown;
  /** 最后一次尝试的真实耗时（不含重试退避）。 */
  latencyMs: number;
  /** 整次调用耗时（含重试与退避），用于 P95 与预算观测。 */
  totalMs: number;
  costCny: number;
  attempts: number;
}

const DEFAULT_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;
const LOCAL_TIMEOUT_MS = 20_000;
const CLOUD_TIMEOUT_MS = 30_000;

/**
 * 只重试可能瞬时恢复的错误：4xx（含 401/403/400）直接失败，避免重复无效调用与重复上传画面。
 * `http` 仅承载 5xx/408/425/429，`http_client` 承载其余 4xx，`unauthorized` 承载 401/403。
 */
function isRetryable(error: GatewayError): boolean {
  if (error.code === "timeout" || error.code === "network" || error.code === "invalid_json") return true;
  if (error.code !== "http") return false;
  if (error.status === undefined) return true;
  return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
}

/** HTTP 状态分流：401/403 归授权、5xx/限流归可重试、其余 4xx 归请求本身有问题。 */
function httpError(response: Response): GatewayError {
  const status = response.status;
  const retryAfterMs = parseRetryAfter(response);
  if (status === 401 || status === 403) {
    return new GatewayError("unauthorized", `模型端点拒绝访问（${status}）`, status, retryAfterMs);
  }
  const code = status >= 500 || status === 408 || status === 425 || status === 429 ? "http" : "http_client";
  return new GatewayError(code, `模型端点返回 ${status}`, status, retryAfterMs);
}

function parseRetryAfter(response: Response): number | undefined {
  const headers = response.headers as unknown as { get?: (name: string) => string | null } | undefined;
  const raw = headers?.get?.("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  const at = Date.parse(raw);
  if (!Number.isNaN(at)) return Math.min(Math.max(0, at - Date.now()), MAX_RETRY_DELAY_MS);
  return undefined;
}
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
  /** 外部成本账本：返回本月已花费（元）。存在时预算判断以此为准，不再累加 model.budget.usedCny。 */
  budgetUsageCny?: (modelId: string) => number;
  /** 每日/每月成本上限配置器（T09072）；缺省不启用全局预算。 */
  budgetConfig?: () => AiBudgetConfig | undefined;
  /** 今日某模型已花费（元）；预算判定使用真实账本。 */
  dailyUsageCny?: (modelId: string) => number;
  /** 本月某模型已花费（元）；缺省回退 budgetUsageCny / model.budget.usedCny。 */
  monthlyUsageCny?: (modelId: string) => number;
  /** 超限通知回调：在拒绝云调用前触发（可用于审计/应用内提示）。 */
  onBudgetBlocked?: (info: BudgetBlockedInfo) => void;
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
    try {
      return await this.completeWithBudget(model, request, options);
    } catch (error) {
      // 调用失败归属到模型，供运行时健康统计（不改变错误码与脱敏消息）。
      if (error instanceof GatewayError && !error.modelId) error.modelId = model.id;
      throw error;
    }
  }

  private async completeWithBudget(
    model: AiModel,
    request: CompleteRequest,
    options: CompleteOptions,
  ): Promise<CompleteResult> {
    const endpoint = validateEndpoint(model.baseUrl, model.privacy);
    if (!endpoint.ok) throw new GatewayError("endpoint_blocked", endpoint.reason ?? "端点不合规");

    const tokens = estimateTokens(request);
    const costCny = ((model.pricePer1kCny ?? 0) * tokens) / 1000;
    const rejectBudget = (info: BudgetBlockedInfo): never => {
      this.deps.onBudgetBlocked?.(info);
      throw new GatewayError("budget", info.message, undefined, undefined, model.id, info.scope);
    };

    // 预算按"真实账本"判断：模型对象每次从配置解析出来都是新副本，直接累加 usedCny 会丢。
    const legacySpentCny = this.deps.budgetUsageCny?.(model.id) ?? model.budget?.usedCny ?? 0;
    if (model.budget && legacySpentCny + costCny > model.budget.monthlyCny) {
      rejectBudget({
        modelId: model.id,
        scope: "monthly",
        spentCny: legacySpentCny,
        limitCny: model.budget.monthlyCny,
        estimatedCostCny: costCny,
        message: "本月 AI 预算已用尽，停止云调用；本地模型与监控录像不受影响",
      });
    }
    // 每日/每月全局预算配置：仅拦截云模型；本地模型始终保留（T09072）。
    if (model.privacy === "cloud") {
      const config = this.deps.budgetConfig?.();
      if (config) {
        const dailySpentCny = this.deps.dailyUsageCny?.(model.id) ?? 0;
        const monthlySpentCny =
          this.deps.monthlyUsageCny?.(model.id) ?? this.deps.budgetUsageCny?.(model.id) ?? model.budget?.usedCny ?? 0;
        const decision = evaluateBudget({
          dailyLimitCny: config.dailyCny,
          monthlyLimitCny: config.monthlyCny,
          dailySpentCny,
          monthlySpentCny,
          estimatedCostCny: costCny,
        });
        if (!decision.allowed && decision.scope) {
          rejectBudget({
            modelId: model.id,
            scope: decision.scope,
            spentCny: decision.spentCny,
            limitCny: decision.limitCny,
            estimatedCostCny: costCny,
            message: decision.message ?? "AI 云预算已达上限，停止云调用；本地模型仍可用",
          });
        }
      }
    }

    const timeoutMs =
      options.timeoutMsOverride ?? (model.privacy === "local" ? LOCAL_TIMEOUT_MS : CLOUD_TIMEOUT_MS);
    const maxAttempts = 1 + (options.maxRetries ?? 1);
    const now = this.deps.now ?? Date.now;
    const started = now();
    // 整次调用共享一个总预算：单次超时 × 尝试次数只是最坏上限，不能变成每条事件 60s。
    const deadline = started + (options.deadlineMs ?? timeoutMs * maxAttempts);
    let lastError: GatewayError | null = null;
    let lastAttemptStarted = started;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const remaining = deadline - now();
      if (remaining < 1) {
        lastError = new GatewayError("timeout", `调用总预算 ${options.deadlineMs ?? timeoutMs * maxAttempts}ms 已用尽`);
        break;
      }
      const attemptTimeoutMs = Math.max(1, Math.min(timeoutMs, remaining));
      lastAttemptStarted = now();
      try {
        const text = await this.callOnce(model, request, options, attemptTimeoutMs);
        const json = request.json ? extractJson(text) : undefined;
        const result: CompleteResult = {
          modelId: model.id,
          text,
          json,
          latencyMs: now() - lastAttemptStarted,
          totalMs: now() - started,
          costCny,
          attempts: attempt,
        };
        // 只有没有外部账本时才就地累加，避免与审计台账重复计数。
        if (model.budget && !this.deps.budgetUsageCny) model.budget.usedCny += costCny;
        this.deps.onUsage?.(model.id, costCny);
        return result;
      } catch (error) {
        const gatewayError =
          error instanceof GatewayError ? error : new GatewayError("network", redact(String(error)));
        lastError = gatewayError;
        if (!isRetryable(gatewayError) || attempt === maxAttempts || options.signal?.aborted) break;
        const baseDelay = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
        const backoffMs = Math.min(MAX_RETRY_DELAY_MS, baseDelay * 2 ** (attempt - 1));
        const waitMs = Math.max(backoffMs, gatewayError.retryAfterMs ?? 0);
        const cappedWait = Math.min(waitMs, Math.max(0, deadline - now()));
        if (cappedWait > 0) await this.sleep(cappedWait, options.signal);
        if (options.signal?.aborted) break;
      }
    }
    throw lastError ?? new GatewayError("network", "模型调用失败");
  }

  /** 可中断等待：暂停/关闭时不必等退避结束才返回。 */
  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener("abort", finish, { once: true });
    });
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
        throw httpError(response);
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
