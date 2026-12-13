import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { planFrames } from "./frameSelector";
import { ModelGateway } from "./modelGateway";
import { ObservationStore } from "./observationStore";
import { AiPipeline } from "./pipeline";
import type { QueuedEvent, ReviewEngineLike } from "./pipeline";
import type { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiModel, Observation, SceneRule } from "./types";
import { VlmEngine } from "./vlmEngine";

/** 云上传逐次授权的展示信息；不包含原始帧或密钥。 */
export interface CloudConsentInfo {
  sceneId: string;
  sceneName: string;
  modelId: string;
  modelLabel: string;
  frameCount: number;
  policy: SceneRule["privacy"]["modelPolicy"];
  faceBlur: boolean;
  /** 测试请求来源的真机名称；流水线事件为空。 */
  deviceName?: string;
}

/**
 * AI 值守运行时（T08604）：把状态机、模型网关、事件收集、VLM、观察存储与告警串成
 * 生产链路，并把流水线产出的真实 Observation 暴露给 App / 对话 / 叠层。
 *
 * 不伪造观察：模型不可用时状态机进入 degraded，队列保留，不生成任何 Observation。
 */
export interface AiRuntimeOptions {
  machine: AiStateMachine;
  /** 每次调用读取当前模型配置（设置页修改后无需重启）。 */
  models: () => AiModel[];
  scenes: () => SceneRule[];
  /** 测试注入的复核引擎；缺省用真实 ModelGateway + VlmEngine。 */
  engine?: ReviewEngineLike;
  fetchImpl?: typeof fetch;
  now?: () => number;
  cloudAuthorized?: () => boolean;
  /** 云模型调用前按模型标识读取密钥；缺省视为未配置。 */
  apiKey?: (model: AiModel) => Promise<string | undefined>;
  /** 下一事件需要云上传时通知 UI；用户确认后由 UI 调用 approveCloudOnce。 */
  onCloudConsentRequired?: (info: CloudConsentInfo) => void;
  /** 测试/无人值守场景可跳过逐次确认；生产默认关闭。 */
  autoApproveCloud?: boolean;
  /** 已获全局云授权时的并发路数，默认 2，上限 4；逐次授权场景固定 1。 */
  maxConcurrency?: number;
  /** 新观察入库（无论是否告警）。 */
  onObservation?: (observation: Observation) => void;
  /** 告警策略判定需要通知。 */
  onAlert?: (observation: Observation) => void;
  /** 健康检查超时，默认 5 秒（PRD：connecting 最多 10 秒）。 */
  healthTimeoutMs?: number;
  /** 默认启动 1 秒 tick（超时检查与退避重试）；测试可关闭。 */
  autoTick?: boolean;
}

export interface AiSubmitResult {
  accepted: boolean;
  reason?: string;
  queued?: number;
}

export class AiRuntime {
  readonly store: ObservationStore;
  readonly audit: AiAuditLog;

  private readonly pipeline: AiPipeline;
  private readonly listeners = new Set<(items: Observation[]) => void>();
  private readonly unsubscribeMachine: () => void;
  private ticker?: ReturnType<typeof setInterval>;
  private healthAbort?: AbortController;
  private pumping = false;
  private healthPending = false;
  private disposed = false;
  private pendingCloud: CloudConsentInfo | null = null;
  private cloudAllowedOnce = false;

  constructor(private readonly options: AiRuntimeOptions) {
    const now = options.now ?? Date.now;
    this.store = new ObservationStore(now);
    this.audit = new AiAuditLog(now);
    const alerts = new AlertPolicy({ now });
    const engine: ReviewEngineLike =
      options.engine ?? {
        review: (input) => {
          const gateway = new ModelGateway(options.models(), {
            fetchImpl: options.fetchImpl,
            now,
            onUsage: (modelId, costCny) => this.audit.recordCost(modelId, costCny, now()),
          });
          return new VlmEngine(
            gateway,
            () => this.cloudAllowed(),
            options.apiKey,
          ).review(input);
        },
      };
    this.pipeline = new AiPipeline({
      collector: new EventCollector(options.scenes, { now }),
      engine,
      store: this.store,
      alerts,
      audit: this.audit,
      now,
    });
    this.unsubscribeMachine = options.machine.subscribe((state) => {
      if (state.phase === "connecting") void this.checkHealth();
      if (state.phase === "off" || state.phase === "paused") {
        const dropped = this.pipeline.discard(state.phase === "paused" ? "ai_paused" : "ai_off");
        if (dropped) this.emit();
      }
    });
    if (options.autoTick !== false) this.start();
  }

  /** 启动 1 秒 tick：connecting 超时判定、degraded 到点重试。 */
  start(): void {
    if (this.ticker !== undefined || this.disposed) return;
    this.ticker = setInterval(() => {
      const { machine } = this.options;
      if (machine.phase === "connecting") machine.checkHealthTimeout();
      if (machine.phase === "degraded") machine.retryIfDue();
    }, 1000);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
    this.healthAbort?.abort();
    this.unsubscribeMachine();
    this.listeners.clear();
  }

  /** 事件提交：AI 未开启 / 暂停时不读取任何帧，直接拒绝。 */
  submit(event: AiEvent): AiSubmitResult {
    if (this.disposed) return { accepted: false, reason: "disposed" };
    if (!this.options.machine.canReadFrames()) return { accepted: false, reason: "ai_not_ready" };
    const result = this.pipeline.submit(event);
    // 同一轮事件循环内到达的多路事件先入队，再统一开泵，才能按 2 路并发处理。
    if (result.accepted) queueMicrotask(() => void this.pump());
    return result;
  }

  observations(limit = 50): Observation[] {
    return this.store.listRecent(limit);
  }

  queueSize(): number {
    return this.pipeline.size;
  }

  /** 当前是否停在“等待用户确认云上传”的边界。 */
  pendingCloudConsent(): CloudConsentInfo | null {
    return this.pendingCloud;
  }

  /** 用户确认“仅本次允许上传”：放行队首事件，下一次云调用仍需再次确认。 */
  approveCloudOnce(): boolean {
    const pending = this.pendingCloud;
    if (!pending) return false;
    this.audit.append({
      actor: "user",
      action: "ai.cloud.consent",
      sceneId: pending.sceneId,
      modelId: pending.modelId,
      result: "ok",
      detail: `允许本次上传 ${pending.frameCount} 帧（仅本次，不含音频）`,
    });
    this.pendingCloud = null;
    this.cloudAllowedOnce = true;
    void this.pump();
    return true;
  }

  /** 用户拒绝本次云上传：丢弃队首事件并审计，继续处理下一条（各自重新确认）。 */
  skipCloudOnce(): boolean {
    const pending = this.pendingCloud;
    if (!pending) return false;
    this.pendingCloud = null;
    this.cloudAllowedOnce = false;
    this.pipeline.dropHead("cloud_denied");
    void this.pump();
    return true;
  }

  private cloudAllowed(): boolean {
    return (
      this.options.autoApproveCloud === true ||
      this.cloudAllowedOnce ||
      (this.options.cloudAuthorized?.() ?? false)
    );
  }

  /** 是否有覆盖所有事件的全局云授权；只有这时才能并发处理云事件。 */
  private globalCloudAuthorized(): boolean {
    return this.options.autoApproveCloud === true || (this.options.cloudAuthorized?.() ?? false);
  }

  private concurrency(): number {
    if (!this.globalCloudAuthorized()) return 1;
    return Math.min(4, Math.max(1, this.options.maxConcurrency ?? 2));
  }

  subscribe(listener: (items: Observation[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.observations());
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const items = this.observations();
    for (const listener of this.listeners) listener(items);
  }

  /** 真实健康检查：按本地优先顺序逐一 GET {baseUrl}/models；云模型带上已存密钥。 */
  private async checkHealth(): Promise<void> {
    if (this.disposed || this.healthPending) return;
    this.healthPending = true;
    try {
      const { machine, models } = this.options;
      const candidates = models()
        .filter((model) => model.enabled && model.kind === "vlm" && model.capabilities?.vision)
        .sort((a, b) => Number(b.privacy === "local") - Number(a.privacy === "local"));
      if (!candidates.length) {
        machine.healthFail("no_model");
        return;
      }
      for (const model of candidates) {
        let apiKey: string | undefined;
        if (model.privacy === "cloud") {
          try {
            apiKey = await this.options.apiKey?.(model);
          } catch {
            apiKey = undefined;
          }
        }
        const ok = await this.probe(model.baseUrl, apiKey);
        if (this.disposed) return;
        if (ok) {
          machine.healthOk();
          return;
        }
      }
      machine.healthFail("model_unreachable");
    } finally {
      this.healthPending = false;
    }
  }

  private async probe(baseUrl: string, apiKey?: string): Promise<boolean> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    if (typeof fetchImpl !== "function") return false;
    const controller = new AbortController();
    this.healthAbort?.abort();
    this.healthAbort = controller;
    const timer = setTimeout(() => controller.abort(), this.options.healthTimeoutMs ?? 5000);
    try {
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      if (this.healthAbort === controller) this.healthAbort = undefined;
    }
  }

  /** 队首事件会路由到哪个模型；路由失败返回 null，让流水线自己报 no_model。 */
  private modelForEntry(entry: QueuedEvent): AiModel | null {
    try {
      const gateway = new ModelGateway(this.options.models());
      const { model } = gateway.route({
        task: "verify",
        policy: entry.scene.privacy.modelPolicy,
        imageCount: entry.scene.gate.maxFrames,
        needsJson: true,
        cloudAuthorized: true,
      });
      return model;
    } catch {
      return null;
    }
  }

  private consentInfoFor(entry: QueuedEvent, model: AiModel): CloudConsentInfo {
    const plan = planFrames(entry.event, entry.scene);
    return {
      sceneId: entry.scene.sceneId,
      sceneName: entry.scene.name,
      modelId: model.id,
      modelLabel: model.model,
      frameCount: plan.frames.length,
      policy: entry.scene.privacy.modelPolicy,
      faceBlur: entry.scene.privacy.faceBlur,
    };
  }

  /**
   * 排空队列。逐次授权场景单并发（每条云事件前停一次）；已有全局云授权时按
   * `maxConcurrency`（默认 2 路）并发，满足 T08567 的单 Console 2 路 VLM 要求。
   */
  private async pump(): Promise<void> {
    if (this.pumping || this.disposed || this.pendingCloud) return;
    if (!this.options.machine.canReadFrames()) return;
    this.pumping = true;
    const { machine } = this.options;
    try {
      while (this.pipeline.size && machine.canReadFrames()) {
        const entry = this.pipeline.peek();
        if (!entry) break;
        const model = this.modelForEntry(entry);
        if (model?.privacy === "cloud" && !this.cloudAllowed()) {
          const info = this.consentInfoFor(entry, model);
          this.pendingCloud = info;
          this.options.onCloudConsentRequired?.(info);
          break;
        }
        if (machine.phase === "ready") machine.beginAnalysis();
        const outcomes = await this.pipeline.drainBatch(this.concurrency(), () => machine.canReadFrames());
        if (this.concurrency() > 1 || model?.privacy === "cloud") this.cloudAllowedOnce = false;
        let failedReason: string | undefined;
        for (const outcome of outcomes) {
          if (outcome.status === "stored" && outcome.observation) {
            this.options.onObservation?.(outcome.observation);
            if (outcome.notify) this.options.onAlert?.(outcome.observation);
          } else if (outcome.status === "failed" && !failedReason) {
            failedReason = outcome.reason ?? "analysis_failed";
          }
        }
        if (outcomes.some((outcome) => outcome.status === "stored")) this.emit();
        if (failedReason) machine.analysisFail(failedReason);
      }
    } finally {
      if (machine.phase === "analyzing") machine.endAnalysis();
      this.pumping = false;
    }
  }
}
