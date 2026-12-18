import { AiAuditLog } from "./auditLog";
import { AlertPolicy } from "./alertPolicy";
import type { QuietHours } from "./alertPolicy";
import { EventCollector } from "./eventCollector";
import { FeedbackStore } from "./feedback";
import type { FeedbackReason } from "./feedback";
import { planFrames } from "./frameSelector";
import type { FramePlan } from "./frameSelector";
import { ModelGateway } from "./modelGateway";
import { loadBudgetConfig } from "./budget";
import type { AiBudgetConfig, BudgetBlockedInfo } from "./budget";
import { ModelHealthTracker } from "./modelHealth";
import { ObservationStore } from "./observationStore";
import type { KeyValueStorage } from "./persistence";
import { AiPipeline } from "./pipeline";
import type { PipelineOutcome, QueuedEvent, ReviewEngineLike } from "./pipeline";
import type { AiStateMachine } from "./stateMachine";
import type { AiEvent, AiFeedback, AiModel, FeedbackType, Observation, SceneRule } from "./types";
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
  /** 观察与反馈的本地持久化存储（T09065）；缺省仅内存。 */
  storage?: KeyValueStorage;
  /** 云端/本地调用前的帧预处理（裁剪/缩放/人脸模糊，T09066）；缺省复用事件快照。 */
  frameUrls?: (event: AiEvent, plan: FramePlan) => string[] | Promise<string[]>;
  /** 免打扰时段读取器（每次决策实时读取，T09067）；缺省不免打扰。 */
  quietHours?: () => QuietHours | undefined;
  /** 每日/每月成本上限读取器（T09072）；缺省读取 localStorage 预算配置。 */
  budget?: () => AiBudgetConfig;
  /** 云预算超限通知（每模型/范围/自然日仅提示一次）。 */
  onBudgetExceeded?: (info: BudgetBlockedInfo) => void;
  /** 设备离线恢复后允许补分析的时间窗口，默认最近 1 小时（T09074）。 */
  offlineBackfillMs?: number;
}

export interface AiSubmitResult {
  accepted: boolean;
  reason?: string;
  queued?: number;
}

/**
 * 只有这些失败才代表"模型/链路不可用"，才允许把 AI 层整体降级。
 * evidence_missing / invalid_result / http_client 是单条事件或单次请求的数据问题，
 * 把整层停掉只会让 5 路摄像头一起断流（T08567 首轮 24h 实测）。
 */
const HEALTH_FAIL_REASONS = new Set([
  "timeout",
  "network",
  "http",
  "unauthorized",
  "no_model",
  "endpoint_blocked",
]);

export class AiRuntime {
  readonly store: ObservationStore;
  readonly feedback: FeedbackStore;
  readonly audit: AiAuditLog;
  readonly modelHealth = new ModelHealthTracker();

  private readonly pipeline: AiPipeline;
  private readonly listeners = new Set<(items: Observation[]) => void>();
  private readonly feedbackListeners = new Set<(items: AiFeedback[]) => void>();
  private readonly unsubscribeMachine: () => void;
  private ticker?: ReturnType<typeof setInterval>;
  private healthAbort?: AbortController;
  private pumping = false;
  private healthPending = false;
  private disposed = false;
  private pendingCloud: CloudConsentInfo | null = null;
  private cloudAllowedOnce = false;
  /** 在途批次的取消控制：暂停/关闭/卸载时立刻中断云端上传。 */
  private abortInFlight?: AbortController;
  /** 长稳/排障用的累计计数：只增不减，停用重开也保留本次进程内的轨迹。 */
  private counters = { stored: 0, cancelled: 0, contentSkipped: 0, healthFailed: 0 };
  private notifiedBudgetKeys = new Set<string>();
  private lastBudgetBlock: BudgetBlockedInfo | null = null;
  /** 当前离线暂停分析的设备（T09074）。 */
  private readonly offlineDevices = new Set<string>();

  constructor(private readonly options: AiRuntimeOptions) {
    const now = options.now ?? Date.now;
    this.store = new ObservationStore(now, options.storage);
    this.feedback = new FeedbackStore(now, options.storage);
    this.audit = new AiAuditLog(now);
    const alerts = new AlertPolicy({
      now,
      get quietHours() {
        return options.quietHours?.();
      },
    });
    const engine: ReviewEngineLike =
      options.engine ?? {
        review: (input) => {
          const gateway = new ModelGateway(options.models(), {
            fetchImpl: options.fetchImpl,
            now,
            onUsage: (modelId, costCny) => this.audit.recordCost(modelId, costCny, now()),
            budgetUsageCny: (modelId) => this.audit.spentThisMonth(modelId, now()),
            budgetConfig: () => options.budget?.() ?? loadBudgetConfig(),
            dailyUsageCny: (modelId) => this.audit.spentToday(modelId, now()),
            monthlyUsageCny: (modelId) => this.audit.spentThisMonth(modelId, now()),
            onBudgetBlocked: (info) => this.handleBudgetBlocked(info),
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
      frameUrls: options.frameUrls,
      now,
    });
    this.unsubscribeMachine = options.machine.subscribe((state) => {
      if (state.phase === "connecting") void this.checkHealth();
      if (state.phase === "ready" && this.pipeline.size) {
        // 降级恢复后必须自己把泵重新点起来：否则安静场景下队列会一直等着下一条新事件。
        queueMicrotask(() => void this.pump());
      }
      if (state.phase === "off" || state.phase === "paused") {
        this.abortInFlight?.abort();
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
    this.abortInFlight?.abort();
    this.unsubscribeMachine();
    this.listeners.clear();
    this.feedbackListeners.clear();
  }

  /** 主动取消在途批次（暂停/关闭/长稳单轮超时用）；已提交未开始的事件保留在队列。 */
  cancelInFlight(): void {
    this.abortInFlight?.abort();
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

  /**
   * 设备离线：暂停该设备相关摄像头的场景分析，队列保留；UI/审计可见。
   * 正在执行的批次不强制中止（模型请求无法按摄像头单独取消），后续批次不再取该摄像头。
   */
  setDeviceOffline(deviceId: string): void {
    if (this.offlineDevices.has(deviceId)) return;
    this.offlineDevices.add(deviceId);
    this.pipeline.pauseCamera(deviceId);
    this.audit.append({
      actor: "system",
      action: "ai.scene.paused",
      result: "blocked",
      detail: `设备 ${deviceId} 离线，相关场景暂停分析`,
    });
  }

  /**
   * 设备恢复：解除暂停并只补最近 1 小时（可配置）内的事件，过期积压丢弃；随后唤醒处理泵。
   */
  setDeviceOnline(
    deviceId: string,
    now: number = (this.options.now ?? Date.now)(),
  ): { kept: number; dropped: number } {
    const wasOffline = this.offlineDevices.delete(deviceId);
    const result = this.pipeline.resumeCamera(
      deviceId,
      now,
      this.options.offlineBackfillMs ?? 60 * 60 * 1000,
    );
    if (wasOffline) {
      this.audit.append({
        actor: "system",
        action: "ai.device.resumed",
        result: "ok",
        detail: `设备 ${deviceId} 恢复：只补最近 1 小时，保留 ${result.kept} 条，丢弃过期 ${result.dropped} 条`,
      });
    }
    if (result.kept > 0 && !this.disposed) queueMicrotask(() => void this.pump());
    return result;
  }

  isDeviceOffline(deviceId: string): boolean {
    return this.offlineDevices.has(deviceId);
  }

  /** 累计处理计数（本次进程内）：stored 入库、cancelled 取消中断、contentSkipped 单条不合格、healthFailed 链路失败。 */
  countersSnapshot(): { stored: number; cancelled: number; contentSkipped: number; healthFailed: number } {
    return { ...this.counters };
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
    // 全局并发默认 2（上限 4）；同一摄像头仍由 pipeline.drainBatch 保证串行。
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

  /** 订阅反馈列表（含重启 hydrate 的历史反馈）。 */
  subscribeFeedback(listener: (items: AiFeedback[]) => void): () => void {
    this.feedbackListeners.add(listener);
    listener(this.feedbackItems());
    return () => this.feedbackListeners.delete(listener);
  }

  feedbackItems(): AiFeedback[] {
    return this.feedback.list();
  }

  private emitFeedback(): void {
    const items = this.feedbackItems();
    for (const listener of this.feedbackListeners) listener(items);
  }

  /** 记录/更新一条反馈（同 observationId 覆盖为最新，支持撤销后重评）。 */
  recordFeedback(input: {
    observationId: string;
    sceneId: string;
    type: FeedbackType;
    reason?: FeedbackReason;
    note?: string;
  }): AiFeedback {
    const stored = this.feedback.add(input);
    this.emitFeedback();
    return stored;
  }

  /** 撤销某条观察的反馈并落盘。 */
  undoFeedback(observationId: string): boolean {
    const removed = this.feedback.remove(observationId);
    if (!removed) return false;
    this.emitFeedback();
    return true;
  }

  /** 事件删除时级联清理真实 observation 与对应反馈（T09065）。 */
  removeEventData(eventId: string): { observations: number; feedback: number } {
    const observation = this.store.removeByEvent(eventId);
    const feedback = observation ? this.feedback.removeByObservationIds([observation.id]) : 0;
    if (observation) {
      this.emit();
      if (feedback) this.emitFeedback();
      this.audit.append({
        actor: "system",
        action: "ai.observe.prune",
        result: "ok",
        detail: `事件 ${eventId} 删除，级联清理观察 ${observation.id} 与反馈 ${feedback} 条`,
      });
    }
    return { observations: observation ? 1 : 0, feedback };
  }

  /** 按保留期清理观察并级联清理反馈（T09065）。 */
  pruneData(retainDays: number): { observations: number; feedback: number } {
    const removed = this.store.pruneReturning(retainDays);
    if (!removed.length) return { observations: 0, feedback: 0 };
    const feedback = this.feedback.removeByObservationIds(removed.map((item) => item.id));
    this.emit();
    if (feedback) this.emitFeedback();
    this.audit.append({
      actor: "system",
      action: "ai.observe.prune",
      result: "ok",
      detail: `按保留期 ${retainDays} 天清理观察 ${removed.length} 条，级联清理反馈 ${feedback} 条`,
    });
    return { observations: removed.length, feedback };
  }

  /** 最近一次预算拦截信息（供测/诊断；不包含密钥与画面）。 */
  lastBudgetBlocked(): BudgetBlockedInfo | null {
    return this.lastBudgetBlock;
  }

  /** 预算超限提示：同模型/范围/自然日只通知一次，避免逐条事件刷屏。 */
  private handleBudgetBlocked(info: BudgetBlockedInfo): void {
    this.lastBudgetBlock = info;
    const now = (this.options.now ?? Date.now)();
    const d = new Date(now);
    const key = `${info.modelId}:${info.scope}:${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (this.notifiedBudgetKeys.has(key)) return;
    this.notifiedBudgetKeys.add(key);
    this.audit.append({
      actor: "system",
      action: "ai.budget.blocked",
      modelId: info.modelId,
      result: "blocked",
      errorCode: "budget",
      detail: info.message,
    });
    this.options.onBudgetExceeded?.(info);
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
        const probe = await this.probe(model.baseUrl, apiKey);
        if (this.disposed) return;
        this.modelHealth.recordProbe(model.id, probe.ok, probe.latencyMs, (this.options.now ?? Date.now)());
        if (probe.ok) {
          machine.healthOk();
          return;
        }
      }
      machine.healthFail("model_unreachable");
    } finally {
      this.healthPending = false;
    }
  }

  private async probe(baseUrl: string, apiKey?: string): Promise<{ ok: boolean; latencyMs: number }> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    if (typeof fetchImpl !== "function") return { ok: false, latencyMs: 0 };
    const startedAt = (this.options.now ?? Date.now)();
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
      return { ok: response.ok, latencyMs: Math.max(0, (this.options.now ?? Date.now)() - startedAt) };
    } catch {
      return { ok: false, latencyMs: Math.max(0, (this.options.now ?? Date.now)() - startedAt) };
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
        const controller = new AbortController();
        this.abortInFlight = controller;
        const batchLimit =
          model?.privacy === "cloud" && !this.globalCloudAuthorized()
            ? 1
            : this.concurrency();
        const allowCloudNow = this.globalCloudAuthorized() || this.cloudAllowedOnce;
        let outcomes: PipelineOutcome[];
        try {
          outcomes = await this.pipeline.drainBatch(
            batchLimit,
            () => machine.canReadFrames(),
            controller.signal,
            (entry) => {
              const m = this.modelForEntry(entry);
              return !(m?.privacy === "cloud" && !allowCloudNow);
            },
          );
        } finally {
          if (this.abortInFlight === controller) this.abortInFlight = undefined;
        }
        if (!outcomes.length) break;
        if (this.concurrency() > 1 || model?.privacy === "cloud") this.cloudAllowedOnce = false;
        const now = (this.options.now ?? Date.now)();
        let healthFailure: string | undefined;
        const contentFailures: string[] = [];
        const healthFailedEntries: QueuedEvent[] = [];
        let cancelledCount = 0;
        let budgetFailureCount = 0;
        for (const outcome of outcomes) {
          if (outcome.status === "stored" && outcome.observation) {
            this.counters.stored += 1;
            this.modelHealth.recordCall(outcome.observation.modelId, {
              ok: true,
              latencyMs: outcome.observation.latencyMs,
              at: now,
            });
            this.options.onObservation?.(outcome.observation);
            if (outcome.notify) this.options.onAlert?.(outcome.observation);
          } else if (outcome.status === "skipped" && outcome.reason === "cancelled") {
            this.counters.cancelled += 1;
            cancelledCount += 1;
          } else if (outcome.status === "failed") {
            const reason = outcome.reason ?? "analysis_failed";
            if (reason === "budget") {
              // 预算超限只停止云调用，不降级整层（否则本地模型也会被停）；事件不放回队列，避免紧循环。
              budgetFailureCount += 1;
              const fallback: BudgetBlockedInfo = {
                modelId: outcome.modelId ?? "cloud",
                scope: "monthly",
                spentCny: 0,
                limitCny: 0,
                estimatedCostCny: 0,
                message: outcome.message ?? "AI 云预算已达上限，已停止云调用；本地模型与监控录像不受影响",
              };
              if (!this.lastBudgetBlock || this.lastBudgetBlock.message !== fallback.message) {
                this.handleBudgetBlocked(fallback);
              }
              continue;
            }
            if (outcome.modelId) {
              this.modelHealth.recordCall(outcome.modelId, {
                ok: false,
                latencyMs: outcome.latencyMs,
                errorCode: reason,
                at: now,
              });
            }
            // 只有链路/模型级失败才降级；单条事件的数据问题记录后继续，不影响其它摄像头。
            if (HEALTH_FAIL_REASONS.has(reason)) {
              healthFailure = healthFailure ?? reason;
              this.counters.healthFailed += 1;
              // 429/超时/断网等链路失败不丢事件：放回队首，等状态机退避恢复后重试。
              if (outcome.entry) healthFailedEntries.push(outcome.entry);
            } else {
              contentFailures.push(`${outcome.eventId}:${reason}`);
              this.counters.contentSkipped += 1;
            }
          }
        }
        if (budgetFailureCount) {
          this.audit.append({
            actor: "system",
            action: "ai.observe.skip",
            result: "blocked",
            errorCode: "budget",
            detail: `云预算超限，跳过 ${budgetFailureCount} 条云调用（本地模型保留）`,
          });
        }
        if (outcomes.some((outcome) => outcome.status === "stored")) this.emit();
        if (cancelledCount) {
          this.audit.append({
            actor: "system",
            action: "ai.observe.skip",
            result: "blocked",
            detail: `取消中断：${cancelledCount} 条（不计失败）`,
          });
        }
        if (contentFailures.length) {
          this.audit.append({
            actor: "system",
            action: "ai.observe.skip",
            result: "failed",
            detail: `单条事件不合格（不降级）：${contentFailures.join("，")}`,
          });
        }
        if (healthFailedEntries.length) {
          this.pipeline.requeueFront(healthFailedEntries);
          this.audit.append({
            actor: "system",
            action: "ai.observe.requeue",
            result: "blocked",
            errorCode: healthFailure,
            detail: `链路失败（${healthFailure}），${healthFailedEntries.length} 条事件已放回队列，降级恢复后重试`,
          });
        }
        if (healthFailure) machine.analysisFail(healthFailure);
      }
    } finally {
      if (machine.phase === "analyzing") machine.endAnalysis();
      this.pumping = false;
      // 兜底唤醒：submit 的 microtask 可能在 pumping 期间被丢弃，收尾时再检查一次队列。
      if (!this.disposed && this.pipeline.peek() && machine.canReadFrames() && !this.pendingCloud) {
        queueMicrotask(() => void this.pump());
      }
    }
  }
}
