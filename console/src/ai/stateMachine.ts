import type { AiPhase } from "./types";

/** 健康检查上限（PRD §5.2：connecting 最多 10 秒）。 */
export const HEALTH_TIMEOUT_MS = 10_000;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;

export interface AiStateSnapshot {
  phase: AiPhase;
  since: number;
  /** 连续失败次数；健康恢复后归零。 */
  attempts: number;
  nextRetryAt: number | null;
  lastError: string | null;
}

const LABELS: Record<AiPhase, string> = {
  off: "AI 值守已关闭；监控与录像正常",
  connecting: "正在连接本地模型…",
  ready: "AI 值守中 · 按当前模型策略读取画面",
  analyzing: "正在理解画面…",
  degraded: "AI 暂时不可用，监控继续；事件已保留",
  paused: "隐私暂停：AI 不读取画面",
};

/**
 * AI 总开关状态机：off / connecting / ready / analyzing / degraded / paused。
 * 只做状态流转与时间策略，不掺业务逻辑；分析任务由调用方 begin/end。
 */
export class AiStateMachine {
  private snapshot: AiStateSnapshot;
  private listeners = new Set<(state: AiStateSnapshot) => void>();

  constructor(private readonly now: () => number = Date.now) {
    this.snapshot = { phase: "off", since: now(), attempts: 0, nextRetryAt: null, lastError: null };
  }

  get state(): AiStateSnapshot {
    return { ...this.snapshot };
  }

  get phase(): AiPhase {
    return this.snapshot.phase;
  }

  subscribe(listener: (state: AiStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setPhase(phase: AiPhase, patch: Partial<AiStateSnapshot> = {}): boolean {
    if (phase === this.snapshot.phase && Object.keys(patch).length === 0) return false;
    this.snapshot = { ...this.snapshot, phase, since: this.now(), ...patch };
    for (const listener of this.listeners) listener(this.state);
    return true;
  }

  /** 用户开启：off/degraded → connecting；其他状态幂等。 */
  enable(): boolean {
    if (this.snapshot.phase === "connecting" || this.snapshot.phase === "ready" || this.snapshot.phase === "analyzing") {
      return false;
    }
    if (this.snapshot.phase === "paused") return false;
    return this.setPhase("connecting", { nextRetryAt: null, lastError: null });
  }

  /** 隐私暂停：任何活动状态 → paused；paused 幂等。 */
  pause(): boolean {
    if (this.snapshot.phase === "paused" || this.snapshot.phase === "off") return false;
    return this.setPhase("paused", { nextRetryAt: null });
  }

  /** 从暂停恢复：paused → connecting，需要重新健康检查。 */
  resume(): boolean {
    if (this.snapshot.phase !== "paused") return false;
    return this.setPhase("connecting", { nextRetryAt: null, lastError: null });
  }

  /** 关闭：任何状态 → off，清空重试。 */
  disable(): boolean {
    if (this.snapshot.phase === "off") return false;
    return this.setPhase("off", { attempts: 0, nextRetryAt: null, lastError: null });
  }

  healthOk(): boolean {
    if (this.snapshot.phase !== "connecting") return false;
    return this.setPhase("ready", { attempts: 0, nextRetryAt: null, lastError: null });
  }

  /** 健康检查失败：connecting/degraded → degraded，进入指数退避。 */
  healthFail(errorCode = "health_failed"): boolean {
    const attempts = this.snapshot.attempts + 1;
    const nextRetryAt = this.now() + this.backoffFor(attempts);
    return this.setPhase("degraded", { attempts, nextRetryAt, lastError: errorCode });
  }

  /** 单次分析失败也应降级（模型崩溃/超时），保持队列。 */
  analysisFail(errorCode = "analysis_failed"): boolean {
    if (this.snapshot.phase !== "analyzing" && this.snapshot.phase !== "ready") return false;
    return this.healthFail(errorCode);
  }

  beginAnalysis(): boolean {
    if (this.snapshot.phase !== "ready") return false;
    return this.setPhase("analyzing");
  }

  endAnalysis(): boolean {
    if (this.snapshot.phase !== "analyzing") return false;
    return this.setPhase("ready");
  }

  /** 退避到点：degraded → connecting（由调度器按 tick 驱动）。 */
  retryIfDue(): boolean {
    if (this.snapshot.phase !== "degraded" || this.snapshot.nextRetryAt === null) return false;
    if (this.now() < this.snapshot.nextRetryAt) return false;
    return this.setPhase("connecting", { nextRetryAt: null });
  }

  /** connecting 超过 10 秒仍未回执 → degraded。 */
  checkHealthTimeout(): boolean {
    if (this.snapshot.phase !== "connecting") return false;
    if (this.now() - this.snapshot.since < HEALTH_TIMEOUT_MS) return false;
    return this.healthFail("health_timeout");
  }

  backoffFor(attempts: number): number {
    const exponent = Math.max(0, attempts - 1);
    return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_MAX_MS);
  }

  canReadFrames(): boolean {
    return this.snapshot.phase === "ready" || this.snapshot.phase === "analyzing";
  }

  statusText(sceneName?: string, privacyLabel?: string): string {
    if (this.snapshot.phase === "analyzing" && sceneName) return `正在理解：${sceneName}`;
    if (this.snapshot.phase === "ready" && privacyLabel) return `AI 值守中 · ${privacyLabel}`;
    return LABELS[this.snapshot.phase];
  }
}
