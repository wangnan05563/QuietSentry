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
  /** 证据帧图片提供者；缺省复用事件快照。 */
  frameUrls?: (event: AiEvent, plan: FramePlan) => string[];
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
}

interface QueueEntry {
  event: AiEvent;
  scene: SceneRule;
}

/**
 * 事件分析流水线（PRD §10.2）：收集 → 选帧 → VLM → 校验 → 存储 → 告警 → 审计。
 * 有界队列、单并发；失败不阻塞监控；低优先级先丢。
 */
export class AiPipeline {
  private readonly queue: QueueEntry[] = [];
  private readonly queueLimit: number;
  private readonly now: () => number;

  constructor(private readonly deps: PipelineDeps) {
    this.queueLimit = deps.queueLimit ?? 50;
    this.now = deps.now ?? Date.now;
  }

  get size(): number {
    return this.queue.length;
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
  async drain(shouldContinue: () => boolean = () => true): Promise<PipelineOutcome[]> {
    const outcomes: PipelineOutcome[] = [];
    while (this.queue.length && shouldContinue()) {
      const entry = this.queue.shift()!;
      outcomes.push(await this.process(entry));
    }
    return outcomes;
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

  private async process(entry: QueueEntry): Promise<PipelineOutcome> {
    const { event, scene } = entry;
    const plan = planFrames(event, scene);
    const urls = this.deps.frameUrls?.(event, plan) ?? (event.snapshotDataUrl ? plan.frames.map(() => event.snapshotDataUrl!) : []);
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

    try {
      const review = await this.deps.engine.review({ scene, event, frames: plan.frames, imageUrls: urls });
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
        return { eventId: event.eventId, status: "failed", reason: validation.reason ?? "invalid_result" };
      }

      const stored = this.deps.store.add(validation.observation);
      const decision = this.deps.alerts.decide(stored, scene);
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
      };
    } catch (error) {
      const code = (error as { code?: string }).code ?? "unknown";
      this.deps.audit.append({
        actor: "system",
        action: "ai.observe",
        sceneId: scene.sceneId,
        result: "failed",
        errorCode: code,
        detail: `${event.eventId}: ${error instanceof Error ? error.message : String(error)}`,
      });
      return { eventId: event.eventId, status: "failed", reason: code };
    }
  }
}
