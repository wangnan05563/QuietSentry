import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { ModelGateway } from "./modelGateway";
import { ObservationStore } from "./observationStore";
import { AiPipeline } from "./pipeline";
import type { ReviewEngineLike } from "./pipeline";
import type { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiModel, Observation, SceneRule } from "./types";
import { VlmEngine } from "./vlmEngine";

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
          return new VlmEngine(gateway, () => options.cloudAuthorized?.() ?? false).review(input);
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
    if (result.accepted) void this.pump();
    return result;
  }

  observations(limit = 50): Observation[] {
    return this.store.listRecent(limit);
  }

  queueSize(): number {
    return this.pipeline.size;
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

  /** 真实健康检查：GET {baseUrl}/models；只探本地优先的第一个可用 VLM。 */
  private async checkHealth(): Promise<void> {
    if (this.disposed || this.healthPending) return;
    this.healthPending = true;
    try {
      const { machine, models } = this.options;
      const candidates = models().filter(
        (model) => model.enabled && model.kind === "vlm" && model.capabilities?.vision,
      );
      const model = candidates.find((item) => item.privacy === "local") ?? candidates[0];
      if (!model) {
        machine.healthFail("no_model");
        return;
      }
      const ok = await this.probe(model.baseUrl);
      if (this.disposed) return;
      if (ok) machine.healthOk();
      else machine.healthFail("model_unreachable");
    } finally {
      this.healthPending = false;
    }
  }

  private async probe(baseUrl: string): Promise<boolean> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    if (typeof fetchImpl !== "function") return false;
    const controller = new AbortController();
    this.healthAbort?.abort();
    this.healthAbort = controller;
    const timer = setTimeout(() => controller.abort(), this.options.healthTimeoutMs ?? 5000);
    try {
      const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, {
        method: "GET",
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

  /** 单并发排空队列；暂停/关闭时在两条事件之间停下，剩余队列由 discard 清理。 */
  private async pump(): Promise<void> {
    if (this.pumping || this.disposed) return;
    if (!this.options.machine.canReadFrames()) return;
    this.pumping = true;
    const { machine } = this.options;
    try {
      while (this.pipeline.size && machine.canReadFrames()) {
        if (machine.phase === "ready") machine.beginAnalysis();
        const outcomes = await this.pipeline.drain(() => machine.canReadFrames());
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
