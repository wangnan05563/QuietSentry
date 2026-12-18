/**
 * T09168：把 NFR 纯逻辑模块接入真实运行链路。
 *
 * 这里只承担「运行期单例 + 轻量适配」：
 * - 冷启动：main.tsx 打点 → App 挂载后记录样本；
 * - 帧仓：PC 摄像头预览帧只进内存帧仓，关闭/熔断时清零；
 * - 资源释放：本机摄像头与节点监听端口按固定顺序释放并计时；
 * - 权限审计：本机/远程动作统一过权限矩阵并留痕；
 * - 图表重绘：实测单帧耗时并给出 ≤8ms 结论；
 * - soak：收集运行样本并给出 24h 验收结论（不足 24h 明确判未达标）。
 */
import { createColdStartRecorder, evaluateColdStart, type ColdStartPhase, type ColdStartRun, type ColdStartVerdict } from "./coldStart";
import { createFrameVault, type FrameLens, type FrameVault, type FrameVaultStats } from "./frameVault";
import { createAuditTrail, type ActorScope, type AuditRecord, type MonitorAction } from "./permissionIsolation";
import { createResourceReleaseManager, type ReleaseReason, type ReleaseReport, type ResourceHandle } from "./resourceRelease";
import { evaluateChartRedraw, type ChartRedrawVerdict } from "./renderPerf";
import { evaluateSoak, type SoakSample, type SoakVerdict } from "./soakVerifier";

export const pcFrameVault: FrameVault = createFrameVault(4);

let frameSeq = 0;
/** 把预览帧写入仅内存帧仓（不落盘、不上传）。 */
export function cachePreviewFrame(input: {
  jpegBase64: string;
  width: number;
  height: number;
  lens?: FrameLens;
  capturedAt?: number;
}): boolean {
  if (!input.jpegBase64) return false;
  try {
    const binary = atob(input.jpegBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    frameSeq += 1;
    pcFrameVault.put(
      {
        lens: input.lens ?? "main",
        width: input.width,
        height: input.height,
        capturedAt: input.capturedAt ?? Date.now(),
        seq: frameSeq,
      },
      bytes,
    );
    return true;
  } catch {
    return false;
  }
}

export function frameVaultStats(): FrameVaultStats {
  return pcFrameVault.getStats();
}

const coldStartRecorder = createColdStartRecorder();
const COLD_START_STORAGE_KEY = "quietsentry.coldStart.runs";
let coldStartRecorded = false;

export function beginColdStart(): number {
  coldStartRecorded = false;
  return coldStartRecorder.begin();
}

export function markColdStart(phase: ColdStartPhase): number {
  return coldStartRecorder.mark(phase);
}

export function finishColdStart(): ColdStartRun {
  const run = coldStartRecorder.finish();
  if (!coldStartRecorded) {
    coldStartRecorded = true;
    try {
      const raw = window.localStorage.getItem(COLD_START_STORAGE_KEY);
      const runs: ColdStartRun[] = raw ? (JSON.parse(raw) as ColdStartRun[]) : [];
      runs.push(run);
      window.localStorage.setItem(COLD_START_STORAGE_KEY, JSON.stringify(runs.slice(-30)));
    } catch {
      // 本地存储不可用时只保留本次样本，不阻断启动。
    }
  }
  return run;
}

export function coldStartVerdict(): ColdStartVerdict {
  try {
    const raw = window.localStorage.getItem(COLD_START_STORAGE_KEY);
    const runs: ColdStartRun[] = raw ? (JSON.parse(raw) as ColdStartRun[]) : [];
    return evaluateColdStart(runs);
  } catch {
    return evaluateColdStart([]);
  }
}

export const pcResourceManager = createResourceReleaseManager();

export function registerPcResource(handle: ResourceHandle): void {
  pcResourceManager.register(handle);
}

export async function releasePcResources(reason: ReleaseReason): Promise<ReleaseReport> {
  const report = await pcResourceManager.releaseAll(reason);
  pcFrameVault.clear();
  return report;
}

export const monitorAuditTrail = createAuditTrail();

/** 所有监控动作（本机/远程）统一走权限矩阵并落审计轨迹。 */
export function performMonitorAction(
  actor: ActorScope,
  action: MonitorAction,
  detail?: string,
): { allowed: boolean; record: AuditRecord } {
  const { decision, entry } = monitorAuditTrail.perform({ actor, action, detail });
  return { allowed: decision.allowed, record: entry };
}

const chartFrameDurations: number[] = [];
let lastChartVerdict: ChartRedrawVerdict | null = null;

export function recordChartRedraw(elapsedMs: number, pointCount: number, windowSeconds = 60): ChartRedrawVerdict {
  chartFrameDurations.push(Math.max(0, elapsedMs));
  if (chartFrameDurations.length > 120) chartFrameDurations.shift();
  lastChartVerdict = evaluateChartRedraw({
    frameDurationsMs: chartFrameDurations,
    pointCount,
    renderer: "canvas2d",
    windowSeconds,
  });
  return lastChartVerdict;
}

export function latestChartVerdict(): ChartRedrawVerdict | null {
  return lastChartVerdict;
}

const soakSamples: SoakSample[] = [];

/** 记录一条运行期连接监控样本，供 24h soak 判定。 */
export function recordSoakSample(sample: SoakSample): void {
  soakSamples.push(sample);
  if (soakSamples.length > 20000) soakSamples.shift();
}

export function currentSoakVerdict(): SoakVerdict {
  return evaluateSoak(soakSamples);
}