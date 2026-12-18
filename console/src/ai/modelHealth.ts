/**
 * 模型健康与延迟观测（T09072）：记录每次推理调用与健康探测的延迟/成功率，
 * 供设置页展示“模型健康 / 延迟 / 调用次数”。仅内存统计，不含画面与密钥。
 */
export type ModelHealthStatus = "healthy" | "degraded" | "unknown";

export interface ModelHealthSnapshot {
  modelId: string;
  calls: number;
  successes: number;
  failures: number;
  successRate: number | null;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastAt: number | null;
  lastErrorCode?: string;
  probeOk?: boolean;
  probeLatencyMs?: number | null;
  probeAt?: number | null;
  status: ModelHealthStatus;
}

interface MutableHealth {
  modelId: string;
  calls: number;
  successes: number;
  failures: number;
  latencyTotalMs: number;
  latencySamples: number;
  lastLatencyMs: number | null;
  lastAt: number | null;
  lastOk: boolean | null;
  lastErrorCode?: string;
  probeOk?: boolean;
  probeLatencyMs?: number | null;
  probeAt?: number | null;
}

export class ModelHealthTracker {
  private readonly records = new Map<string, MutableHealth>();

  private ensure(modelId: string): MutableHealth {
    let record = this.records.get(modelId);
    if (!record) {
      record = {
        modelId,
        calls: 0,
        successes: 0,
        failures: 0,
        latencyTotalMs: 0,
        latencySamples: 0,
        lastLatencyMs: null,
        lastAt: null,
        lastOk: null,
      };
      this.records.set(modelId, record);
    }
    return record;
  }

  recordCall(
    modelId: string,
    input: { ok: boolean; latencyMs?: number; errorCode?: string; at?: number },
  ): void {
    if (!modelId) return;
    const record = this.ensure(modelId);
    record.calls += 1;
    if (input.ok) {
      record.successes += 1;
      record.lastErrorCode = undefined;
    } else {
      record.failures += 1;
      record.lastErrorCode = input.errorCode;
    }
    record.lastOk = input.ok;
    record.lastAt = input.at ?? Date.now();
    if (typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs) && input.latencyMs >= 0) {
      record.lastLatencyMs = input.latencyMs;
      record.latencyTotalMs += input.latencyMs;
      record.latencySamples += 1;
    }
  }

  recordProbe(modelId: string, ok: boolean, latencyMs: number, at = Date.now()): void {
    if (!modelId) return;
    const record = this.ensure(modelId);
    record.probeOk = ok;
    record.probeLatencyMs = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : null;
    record.probeAt = at;
  }

  snapshot(modelIds?: string[]): ModelHealthSnapshot[] {
    const ids = modelIds?.length ? modelIds : Array.from(this.records.keys());
    const seen = new Set<string>();
    const result: ModelHealthSnapshot[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const record = this.records.get(id);
      if (!record) {
        result.push({
          modelId: id,
          calls: 0,
          successes: 0,
          failures: 0,
          successRate: null,
          avgLatencyMs: null,
          lastLatencyMs: null,
          lastAt: null,
          status: "unknown",
        });
        continue;
      }
      const degraded = record.probeOk === false || (record.lastOk === false && record.probeOk !== true);
      const healthy = record.probeOk === true || record.successes > 0;
      result.push({
        modelId: id,
        calls: record.calls,
        successes: record.successes,
        failures: record.failures,
        successRate: record.calls ? record.successes / record.calls : null,
        avgLatencyMs: record.latencySamples ? record.latencyTotalMs / record.latencySamples : null,
        lastLatencyMs: record.lastLatencyMs,
        lastAt: record.lastAt,
        lastErrorCode: record.lastErrorCode,
        probeOk: record.probeOk,
        probeLatencyMs: record.probeLatencyMs,
        probeAt: record.probeAt,
        status: degraded ? "degraded" : healthy ? "healthy" : "unknown",
      });
    }
    return result;
  }

  statusLabel(status: ModelHealthStatus): string {
    return status === "healthy" ? "健康" : status === "degraded" ? "异常/需关注" : "尚未调用";
  }
}