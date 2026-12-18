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
export const DEFAULT_OFFLINE_BACKFILL_MS = 60 * 60 * 1000;

/** 队列优先级：显式 priority 优先；否则声音/低置信度视为 info，其余先按 watch 排队。 */
export function queuedPriority(entry: QueuedEvent): Severity {
  if (entry.event.priority) return entry.event.priority;
  if (entry.event.type === "sound" || entry.event.confidence < 0.5) return "info";
  return "watch";
}

function priorityRank(priority: Severity): number {
  if (priority === "urgent") return 3;
  if (priority === "watch") return 2;
  return 1;
}

function cameraOf(entry: QueuedEvent): string {
  return entry.scene.cameraId || entry.event.deviceId;
}

export class AiPipeline {
  private readonly queue: QueuedEvent[] = [];
  private readonly queueLimit: number;
  private readonly now: () => number;
  /** 设备离线导致暂停分析的摄像头（T09074）：队列保留，恢复时只补最近 1 小时。 */
  private readonly pausedCameras = new Set<string>();

  constructor(private readonly deps: PipelineDeps) {
    this.queueLimit = deps.queueLimit ?? 50;
    this.now = deps.now ?? Date.now;
  }

  get size(): number {
    return this.queue.length;
  }

  /** 队首事件（不弹出）；离线暂停的摄像头不参与取队首。 */
  peek(): QueuedEvent | undefined {
    return this.queue.find((entry) => !this.pausedCameras.has(cameraOf(entry)));
  }

  isCameraPaused(cameraId: string): boolean {
    return this.pausedCameras.has(cameraId);
  }

  pauseCamera(cameraId: string): void {
    this.pausedCameras.add(cameraId);
  }

  /**
   * 摄像头恢复：解除暂停，并只保留该摄像头最近 `windowMs`（默认 1 小时）内的事件；
   * 过期积压直接丢弃并审计，避免离线期间旧事件恢复后集中抢占算力。
   */
  resumeCamera(
    cameraId: string,
    now: number = this.now(),
    windowMs: number = DEFAULT_OFFLINE_BACKFILL_MS,
  ): { kept: number; dropped: number } {
    this.pausedCameras.delete(cameraId);
    const cutoff = now - Math.max(0, windowMs);
    let kept = 0;
    let dropped = 0;
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const entry = this.queue[index];
      if (cameraOf(entry) !== cameraId) continue;
      if (entry.event.occurredAt < cutoff) {
        this.queue.splice(index, 1);
        dropped += 1;
      } else {
        kept += 1;
      }
    }
    this.deps.audit.append({
      actor: "system",
      action: "ai.device.backfill",
      sceneId: this.queue.find((entry) => cameraOf(entry) === cameraId)?.scene.sceneId,
      result: "ok",
      detail: `设备 ${cameraId} 恢复：只保留最近 ${Math.round(windowMs / 60000)} 分钟内 ${kept} 条，丢弃过期 ${dropped} 条`,
    });
    return { kept, dropped };
  }

  /** 用户拒绝本次云上传：丢弃队首并审计，后续事件继续走各自的授权。 */
  dropHead(reason = "cloud_denied"): PipelineOutcome | undefined {
    const index = this.queue.findIndex((entry) => !this.pausedCameras.has(cameraOf(entry)));
    if (index < 0) return undefined;
    const [entry] = this.queue.splice(index, 1);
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
    const incoming: QueuedEvent = { event, scene: result.scene };
    if (this.queue.length >= this.queueLimit) {
      const incomingPriority = priorityRank(queuedPriority(incoming));
      let dropIndex = -1;
      let lowestPriority = Number.POSITIVE_INFINITY;
      for (let index = 0; index < this.queue.length; index += 1) {
        const candidateRank = priorityRank(queuedPriority(this.queue[index]));
        if (candidateRank < lowestPriority) {
          lowestPriority = candidateRank;
          dropIndex = index;
        }
      }
      // 队列已满：只有来件优先级严格更高时才挤掉最低优先级任务；urgent 永不被 info/watch 挤掉。
      if (dropIndex < 0 || lowestPriority >= incomingPriority) {
        this.deps.audit.append({
          actor: "system",
          action: "ai.queue.drop",
          sceneId: result.scene.sceneId,
          result: "blocked",
          detail: `队列已满，拒绝低优先级事件 ${event.eventId}（队列最低优先级 ${lowestPriority >= incomingPriority ? lowestPriority : "none"}）`,
        });
        return { accepted: false, reason: "queue_full" };
      }
      const [dropped] = this.queue.splice(dropIndex, 1);
      this.deps.audit.append({
        actor: "system",
        action: "ai.queue.drop",
        sceneId: dropped.scene.sceneId,
        result: "blocked",
        detail: `队列已满，丢弃低优先级任务 ${dropped.event.eventId}，保留高优先级事件 ${event.eventId}`,
      });
    }
    this.enqueue(incoming);
    return { accepted: true, queued: this.queue.length };
  }

  /** 按优先级稳定入队：同优先级保持先来先处理，urgent 始终排在 info/watch 前。 */
  private enqueue(entry: QueuedEvent): void {
    const rank = priorityRank(queuedPriority(entry));
    let index = this.queue.length;
    for (let i = 0; i < this.queue.length; i += 1) {
      if (priorityRank(queuedPriority(this.queue[i])) < rank) {
        index = i;
        break;
      }
    }
    this.queue.splice(index, 0, entry);
  }

  /**
   * 逐条处理队列；`shouldContinue` 为假时（隐私暂停/关闭）在两条事件之间停下，
   * 剩余事件保留在队列里，由 `discard` 显式清理并审计。
   */
  /** 取下一个可处理事件：跳过离线暂停摄像头，并按选择器过滤。 */
  private takeNext(
    accept?: (entry: QueuedEvent) => boolean,
    excludeCameras?: Set<string>,
  ): QueuedEvent | undefined {
    for (let index = 0; index < this.queue.length; index += 1) {
      const entry = this.queue[index];
      const camera = cameraOf(entry);
      if (this.pausedCameras.has(camera)) continue;
      if (excludeCameras?.has(camera)) continue;
      if (accept && !accept(entry)) continue;
      this.queue.splice(index, 1);
      return entry;
    }
    return undefined;
  }

  async drain(shouldContinue: () => boolean = () => true, signal?: AbortSignal): Promise<PipelineOutcome[]> {
    const outcomes: PipelineOutcome[] = [];
    while (shouldContinue() && !signal?.aborted) {
      const entry = this.takeNext();
      if (!entry) break;
      outcomes.push(await this.process(entry, signal));
    }
    return outcomes;
  }

  /** 只处理队首一条；AI Runtime 用它在每条事件之间插入云上传授权。 */
  async drainOne(shouldContinue: () => boolean = () => true, signal?: AbortSignal): Promise<PipelineOutcome[]> {
    if (!shouldContinue() || signal?.aborted) return [];
    const entry = this.takeNext();
    if (!entry) return [];
    return [await this.process(entry, signal)];
  }

  /**
   * 并发处理最多 `limit` 条：全局并发由调用方控制（默认 2），同一摄像头严格串行（每批每个
   * cameraId 最多取 1 条）；队列按优先级稳定排序，urgent 先于 watch/info。
   * `acceptEntry` 用于跳过当前需要逐次云上传授权的事件；离线摄像头自动跳过。
   * `signal` 会透传到模型调用，暂停/关闭/卸载时可立刻中断在途的云端上传。
   */
  async drainBatch(
    limit: number,
    shouldContinue: () => boolean = () => true,
    signal?: AbortSignal,
    acceptEntry?: (entry: QueuedEvent) => boolean,
  ): Promise<PipelineOutcome[]> {
    const batch: QueuedEvent[] = [];
    const cameras = new Set<string>();
    const max = Math.max(1, limit);
    while (batch.length < max && shouldContinue() && !signal?.aborted) {
      const entry = this.takeNext(acceptEntry, cameras);
      if (!entry) break;
      cameras.add(cameraOf(entry));
      batch.push(entry);
    }
    if (!batch.length) return [];
    return Promise.all(batch.map((entry) => this.process(entry, signal)));
  }

  /**
   * 把链路级失败的事件放回队首（保持原顺序，同时维持优先级顺序，避免 urgent 被普通事件压后）。
   */
  requeueFront(entries: QueuedEvent[]): number {
    if (!entries.length) return 0;
    for (const entry of entries) this.enqueue(entry);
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
