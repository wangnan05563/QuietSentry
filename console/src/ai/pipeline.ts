import { AlertPolicy } from "./alertPolicy";
import { AiAuditLog } from "./auditLog";
import { EventCollector } from "./eventCollector";
import { planFrames } from "./frameSelector";
import type { FramePlan } from "./frameSelector";
import type { ReviewInput, ReviewOutput } from "./vlmEngine";
import { validateObservation } from "./resultValidator";
import { ObservationStore } from "./observationStore";
import type { AiEvent, Observation, SceneRule, Severity } from "./types";

export interface ReviewEngineLike {
  review(input: ReviewInput): Promise<ReviewOutput>;
}

export interface PipelineDeps {
  collector: EventCollector;
  engine: ReviewEngineLike;
  store: ObservationStore;
  alerts: AlertPolicy;
  audit: AiAuditLog;
  /** 证据帧图片提供者（可异步：裁剪/缩放/人脸模糊后的 dataURL）；缺省复用事件快照。 */
  frameUrls?: (event: AiEvent, plan: FramePlan) => string[] | Promise<string[]>;
  queueLimit?: number;
  now?: () => number;
}

export interface PipelineOutcome {
  eventId: string;
  status: "stored" | "failed" | "skipped";
  observation?: Observation;
  notify?: boolean;
  severity?: Severity;
  reason?: string;
  /** 结果可用但质量可疑（empty_labels / unknown_labels）。 */
  flags?: string[];
  /** 失败归属的模型与错误消息（预算拦截/链路失败供通知与健康统计）。 */
  modelId?: string;
  latencyMs?: number;
  message?: string;
  /** 失败时保留原队列项：链路级失败由运行时放回队首，降级恢复后重试不丢事件。 */
  entry?: QueuedEvent;
}

export interface QueuedEvent {
  event: AiEvent;
  scene: SceneRule;
}

/**
 * 事件分析流水线（PRD §10.2）：收集 → 选帧 → VLM → 校验 → 存储 → 告警 → 审计。
 * 有界队列、单并发；失败不阻塞监控；低优先级先丢。
 */
export class AiPipeline {
  private readonly queue: QueuedEvent[] = [];
  private readonly queueLimit: number;
  private readonly now: () => number;

  constructor(private readonly deps: PipelineDeps) {
    this.queueLimit = deps.queueLimit ?? 50;
    this.now = deps.now ?? Date.now;
  }

  get size(): number {
    return this.queue.length;
  }

  /** 队首事件（不弹出）；云上传逐次授权需要在处理前查看场景与模型。 */
  peek(): QueuedEvent | undefined {
    return this.queue[0];
  }

  /** 用户拒绝本次云上传：丢弃队首并审计，后续事件继续走各自的授权。 */
  dropHead(reason = "cloud_denied"): PipelineOutcome | undefined {
    const entry = this.queue.shift();
    if (!entry) return undefined;
    this.deps.audit.append({
      actor: "user",
      action: "ai.cloud.deny",
      sceneId: entry.scene.sceneId,
      result: "blocked",
      detail: `用户拒绝云上传，丢弃事件 ${entry.event.eventId}`,
    });
    return { eventId: entry.event.eventId, status: "skipped", reason };
  }

  submit(event: AiEvent): { accepted: boolean; reason?: string; queued?: number } {
    const result = this.deps.collector.ingest(event);
    if (!result.accepted || !result.scene) {
      return { accepted: false, reason: result.reason ?? "no_scene" };
    }
    if (this.queue.length >= this.queueLimit) {
      const dropIndex = this.findDropIndex(event);
      if (dropIndex < 0) {
        this.deps.audit.append({
          actor: "system",
          action: "ai.queue.drop",
          sceneId: result.scene.sceneId,
          result: "blocked",
          detail: `队列已满，丢弃低优先级事件 ${event.eventId}`,
        });
        return { accepted: false, reason: "queue_full" };
      }
      const [dropped] = this.queue.splice(dropIndex, 1);
      this.deps.audit.append({
        actor: "system",
        action: "ai.queue.drop",
        sceneId: dropped.scene.sceneId,
        result: "blocked",
        detail: `队列已满，丢弃 ${dropped.event.eventId}`,
      });
    }
    this.queue.push({ event, scene: result.scene });
    return { accepted: true, queued: this.queue.length };
  }

  /** 队列满时优先丢声音/低置信度事件，保留 watch/urgent 级候选。 */
  private findDropIndex(incoming: AiEvent): number {
    let index = this.queue.findIndex((entry) => entry.event.type === "sound");
    if (index >= 0) return index;
    if (incoming.type === "sound") return -1;
    index = this.queue.findIndex((entry) => entry.event.confidence < 0.5);
    if (index >= 0) return index;
    return this.queue.length ? 0 : -1;
  }

  /**
   * 逐条处理队列；`shouldContinue` 为假时（隐私暂停/关闭）在两条事件之间停下，
   * 剩余事件保留在队列里，由 `discard` 显式清理并审计。
   */
  async drain(shouldContinue: () => boolean = () => true, signal?: AbortSignal): Promise<PipelineOutcome[]> {
    const outcomes: PipelineOutcome[] = [];
    while (this.queue.length && shouldContinue() && !signal?.aborted) {
      const entry = this.queue.shift()!;
      outcomes.push(await this.process(entry, signal));
    }
    return outcomes;
  }

  /** 只处理队首一条；AI Runtime 用它在每条事件之间插入云上传授权。 */
  async drainOne(shouldContinue: () => boolean = () => true, signal?: AbortSignal): Promise<PipelineOutcome[]> {
    if (!this.queue.length || !shouldContinue() || signal?.aborted) return [];
    const entry = this.queue.shift()!;
    return [await this.process(entry, signal)];
  }

  /**
   * 并发处理队首最多 `limit` 条（默认上限 2）。调用方必须保证这些事件都无需逐次授权，
   * 否则会绕过云上传确认；隐私模式下 Runtime 只用 limit=1。
   * `signal` 会透传到模型调用，暂停/关闭/卸载时可立刻中断在途的云端上传。
   */
  async drainBatch(
    limit: number,
    shouldContinue: () => boolean = () => true,
    signal?: AbortSignal,
  ): Promise<PipelineOutcome[]> {
    const batch: QueuedEvent[] = [];
    while (batch.length < Math.max(1, limit) && this.queue.length && shouldContinue() && !signal?.aborted) {
      batch.push(this.queue.shift()!);
    }
    if (!batch.length) return [];
    return Promise.all(batch.map((entry) => this.process(entry, signal)));
  }

  /**
   * 把链路级失败的事件放回队首（保持原顺序）。调用方负责先在状态机降级、
   * 待健康检查恢复后再由泵重试，避免 429/超时/断网直接丢事件。
   */
  requeueFront(entries: QueuedEvent[]): number {
    if (!entries.length) return 0;
    this.queue.unshift(...entries);
    return entries.length;
  }

  /** AI 关闭/隐私暂停时丢弃未开始的任务；调用方已保证不会读取新帧。 */
  discard(reason = "canceled"): number {
    const dropped = this.queue.length;
    if (!dropped) return 0;
    this.queue.length = 0;
    this.deps.audit.append({
      actor: "system",
      action: "ai.queue.discard",
      result: "blocked",
      detail: `丢弃 ${dropped} 条未分析事件（${reason}）`,
    });
    return dropped;
  }

  private async process(entry: QueuedEvent, signal?: AbortSignal): Promise<PipelineOutcome> {
    const { event, scene } = entry;
    if (signal?.aborted) return { eventId: event.eventId, status: "skipped", reason: "cancelled" };
    const plan = planFrames(event, scene);
    const urls = this.deps.frameUrls
      ? await this.deps.frameUrls(event, plan)
      : event.snapshotDataUrl
        ? plan.frames.map(() => event.snapshotDataUrl!)
        : [];
    if (!urls.length) {
      this.deps.audit.append({
        actor: "system",
        action: "ai.observe",
        sceneId: scene.sceneId,
        result: "failed",
        errorCode: "evidence_missing",
        detail: `事件 ${event.eventId} 缺少证据帧`,
      });
      return { eventId: event.eventId, status: "failed", reason: "evidence_missing" };
    }
    if (this.deps.frameUrls) {
      // 只上传处理后的帧：审计记录处理后的帧数/裁剪/长边/人脸模糊，不记录也不上传原图。
      this.deps.audit.append({
        actor: "system",
        action: "ai.frames.prepared",
        sceneId: scene.sceneId,
        result: "ok",
        detail: `事件 ${event.eventId} 预处理帧 ${urls.length} 张（裁剪 ${plan.crop.x},${plan.crop.y},${plan.crop.w},${plan.crop.h}；长边 ${plan.targetLongEdge}；JPEG ${plan.jpegQuality}；人脸模糊 ${plan.faceBlur ? "on" : "off"}）`,
      });
    }

    try {
      const review = await this.deps.engine.review({ scene, event, frames: plan.frames, imageUrls: urls, signal });
      this.deps.audit.recordCost(review.modelId, review.costCny, this.now());
      const validation = validateObservation({
        raw: review.raw,
        eventId: event.eventId,
        scene,
        modelId: review.modelId,
        frames: plan.frames,
        latencyMs: review.latencyMs,
        costCny: review.costCny,
        now: this.now(),
      });
      if (!validation.ok || !validation.observation) {
        this.deps.audit.append({
          actor: "system",
          action: "ai.observe",
          sceneId: scene.sceneId,
          modelId: review.modelId,
          result: "failed",
          errorCode: "invalid_result",
          detail: `${event.eventId}: ${validation.reason ?? "结果不合法"}`,
        });
        return {
          eventId: event.eventId,
          status: "failed",
          reason: validation.reason ?? "invalid_result",
          modelId: review.modelId,
          latencyMs: review.latencyMs,
        };
      }

      const stored = this.deps.store.add(validation.observation);
      const decision = this.deps.alerts.decide(stored, scene);
      if (validation.flags?.length) {
        // 结果可用但质量可疑：单独审计，便于 UI/长稳按标记统计，不当作失败。
        this.deps.audit.append({
          actor: "system",
          action: "ai.observe.quality",
          sceneId: scene.sceneId,
          modelId: stored.modelId,
          result: "ok",
          errorCode: validation.flags.join(","),
          detail: `${event.eventId}: ${stored.summary}（${validation.flags.join(",")}）`,
        });
      }
      this.deps.audit.append({
        actor: "system",
        action: "ai.observe",
        sceneId: scene.sceneId,
        modelId: stored.modelId,
        result: "ok",
        detail: `${event.eventId}: ${stored.summary}（${stored.severity}${stored.uncertain ? "，uncertain" : ""}）`,
      });
      return {
        eventId: event.eventId,
        status: "stored",
        observation: stored,
        notify: decision.notify,
        severity: stored.severity,
        flags: validation.flags,
      };
    } catch (error) {
      const code = (error as { code?: string }).code ?? "unknown";
      if (code === "cancelled") {
        // 用户暂停/关闭/卸载导致的中断不是失败：不触发降级，也不计入失败率。
        this.deps.audit.append({
          actor: "system",
          action: "ai.observe",
          sceneId: scene.sceneId,
          result: "blocked",
          errorCode: code,
          detail: `${event.eventId}: 调用被取消`,
        });
        return { eventId: event.eventId, status: "skipped", reason: code };
      }
      this.deps.audit.append({
        actor: "system",
        action: "ai.observe",
        sceneId: scene.sceneId,
        result: "failed",
        errorCode: code,
        detail: `${event.eventId}: ${error instanceof Error ? error.message : String(error)}`,
      });
      return {
        eventId: event.eventId,
        status: "failed",
        reason: code,
        entry,
        modelId: (error as { modelId?: string }).modelId,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
