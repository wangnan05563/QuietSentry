/** AI 审计与成本台账：脱敏、保留期裁剪、月度汇总（PRD §10.4 / §10.6）。 */

export type AuditResult = "ok" | "blocked" | "failed";

export interface AiAuditEntry {
  id: number;
  at: number;
  actor: string;
  action: string;
  modelId?: string;
  sceneId?: string;
  result: AuditResult;
  errorCode?: string;
  detail?: string;
}

export interface CostRecord {
  at: number;
  modelId: string;
  cny: number;
}

const IMAGE_DATA = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const SECRETS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /("?(?:api[_-]?key|token|secret)"?\s*[:=]\s*)("?)[^"\s,}]+/gi,
];

/** 审计/日志脱敏：不保留原图、密钥与令牌。 */
export function redact(text: string): string {
  let value = text.replace(IMAGE_DATA, "[image]");
  value = value.replace(SECRETS[0], "sk-***");
  value = value.replace(SECRETS[1], "Bearer ***");
  value = value.replace(SECRETS[2], (_m, prefix: string, quote: string) => `${prefix}${quote}***`);
  return value;
}

/** 断言文本中不含明文密钥（用于单测与运行时守卫）。 */
export function assertNoPlaintextSecret(text: string): boolean {
  return redact(text) === text;
}

export class AiAuditLog {
  private entries: AiAuditEntry[] = [];
  private costs: CostRecord[] = [];
  private nextId = 1;

  constructor(private readonly now: () => number = Date.now) {}

  append(entry: Omit<AiAuditEntry, "id" | "at"> & { at?: number }): AiAuditEntry {
    const record: AiAuditEntry = {
      ...entry,
      id: this.nextId++,
      at: entry.at ?? this.now(),
      detail: entry.detail === undefined ? undefined : redact(entry.detail),
    };
    this.entries.push(record);
    return record;
  }

  recordCost(modelId: string, cny: number, at = this.now()): void {
    if (cny <= 0) return;
    this.costs.push({ at, modelId, cny });
  }

  monthTotalCny(at = this.now()): number {
    const date = new Date(at);
    const year = date.getFullYear();
    const month = date.getMonth();
    return this.costs
      .filter((record) => {
        const d = new Date(record.at);
        return d.getFullYear() === year && d.getMonth() === month;
      })
      .reduce((sum, record) => sum + record.cny, 0);
  }

  modelTotalCny(modelId: string): number {
    return this.costs.filter((r) => r.modelId === modelId).reduce((sum, r) => sum + r.cny, 0);
  }

  /** 今日某模型（省略则全部模型）已花费；按本地时区自然日计算。 */
  spentToday(modelId?: string, at = this.now()): number {
    const date = new Date(at);
    const year = date.getFullYear();
    const month = date.getMonth();
    const day = date.getDate();
    return this.costs
      .filter((record) => {
        if (modelId !== undefined && record.modelId !== modelId) return false;
        const d = new Date(record.at);
        return d.getFullYear() === year && d.getMonth() === month && d.getDate() === day;
      })
      .reduce((sum, record) => sum + record.cny, 0);
  }

  /** 本月某模型（省略则全部模型）已花费（预算守卫的真实账本）。 */
  spentThisMonth(modelId?: string, at = this.now()): number {
    const date = new Date(at);
    const year = date.getFullYear();
    const month = date.getMonth();
    return this.costs
      .filter((record) => {
        if (modelId !== undefined && record.modelId !== modelId) return false;
        const d = new Date(record.at);
        return d.getFullYear() === year && d.getMonth() === month;
      })
      .reduce((sum, record) => sum + record.cny, 0);
  }

  /** 保留期裁剪：AI 审计默认保留更久（90 天），但不得无限增长。 */
  prune(retainDays = 90, at = this.now()): number {
    const cutoff = at - retainDays * 24 * 3600 * 1000;
    const before = this.entries.length + this.costs.length;
    this.entries = this.entries.filter((entry) => entry.at >= cutoff);
    this.costs = this.costs.filter((record) => record.at >= cutoff);
    return before - this.entries.length - this.costs.length;
  }

  list(limit = 100): AiAuditEntry[] {
    return this.entries.slice(-limit);
  }

  exportJsonl(): string {
    return this.entries
      .map((entry) =>
        JSON.stringify({
          id: entry.id,
          at: new Date(entry.at).toISOString(),
          actor: entry.actor,
          action: entry.action,
          model: entry.modelId ?? null,
          scene: entry.sceneId ?? null,
          result: entry.result,
          error: entry.errorCode ?? null,
          detail: entry.detail ?? null,
        }),
      )
      .join("\n");
  }
}
