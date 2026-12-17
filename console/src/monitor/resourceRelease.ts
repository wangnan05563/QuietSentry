/**
 * 资源快速释放机制（PRD v1.2 §11.1 NFR-PCM-11 / §5.7.1 / §7.2 PCM-FR-19）。
 *
 * 约束：
 * - 关闭摄像头 / 停止节点 / 退出 Console 后 1 s 内释放相机句柄与监听端口（含 mDNS 注销）；
 * - 连续启停 50 次无句柄泄漏；
 * - 释放顺序固定：观看连接 → 相机句柄 → 监听端口 → mDNS 记录，避免端口先关后仍有取帧回调。
 *
 * 句柄抽象成「具名 close 回调」，由 Rust 侧/前端 store 在真正创建资源时注册；
 * 本模块只负责计时、顺序、超时判定与泄漏自检，不做任何 I/O。
 */

/** 释放预算：关闭摄像头 / 停止节点 / 退出 Console 后 1 s 内全部释放完毕。 */
export const RESOURCE_RELEASE_DEADLINE_MS = 1000;
/** 连续启停次数（NFR-PCM-11 验收口径）。 */
export const RESOURCE_SOAK_CYCLES = 50;

export type ReleaseResourceKind = "viewer" | "camera" | "httpListener" | "httpsListener" | "mdns";

/** 释放顺序：先断开观看端，再释放相机句柄，再关监听端口，最后注销 mDNS。 */
const RELEASE_ORDER: ReleaseResourceKind[] = ["viewer", "camera", "httpListener", "httpsListener", "mdns"];

export type ReleaseReason = "camera_off" | "node_stop" | "console_exit";

export interface ResourceHandle {
  kind: ReleaseResourceKind;
  id: string;
  /** 释放该句柄；允许同步返回或返回 Promise。 */
  close: () => void | Promise<void>;
}

export interface ReleaseReport {
  reason: ReleaseReason;
  /** 本次实际释放的句柄 id（按释放顺序）。 */
  released: string[];
  /** 释放耗时（毫秒，从 releaseAll 入口到全部 close 完成或超时）。 */
  elapsedMs: number;
  withinDeadline: boolean;
  /** 超时仍未完成的句柄 id。 */
  timedOut: string[];
  /** 释放后仍处于注册状态的句柄数（正常应为 0）。 */
  remaining: number;
  /** close 抛错的句柄 id（不阻断其余句柄释放）。 */
  failed: string[];
}

export interface ResourceReleaseManager {
  /** 注册一个句柄；同一 kind+id 重复注册会先关闭旧句柄再替换。 */
  register(handle: ResourceHandle): void;
  /** 按 kind 查看当前已注册句柄数。 */
  count(kind?: ReleaseResourceKind): number;
  /** 释放全部句柄（或指定 reason 对应的子集），带 1 s 预算计时。 */
  releaseAll(reason: ReleaseReason): Promise<ReleaseReport>;
  /** 当前仍处于注册状态的句柄 id 列表。 */
  liveIds(): string[];
}

export interface ResourceReleaseOptions {
  deadlineMs?: number;
  now?: () => number;
  /** 每释放一个句柄时回调（用于写审计/日志）。 */
  onReleased?: (handle: ResourceHandle, reason: ReleaseReason) => void;
}

const REASON_SCOPE: Record<ReleaseReason, ReleaseResourceKind[]> = {
  // 关闭摄像头：只释放相机句柄（节点监听与 mDNS 保持运行，PRD §7.1 E_CAM_OFF）。
  camera_off: ["camera"],
  // 停止节点：释放相机、端口与 mDNS（观看端随之 EOF）。
  node_stop: ["viewer", "camera", "httpListener", "httpsListener", "mdns"],
  // 退出 Console：全部释放。
  console_exit: ["viewer", "camera", "httpListener", "httpsListener", "mdns"],
};

export function createResourceReleaseManager(options: ResourceReleaseOptions = {}): ResourceReleaseManager {
  const deadlineMs = options.deadlineMs ?? RESOURCE_RELEASE_DEADLINE_MS;
  const now = options.now ?? (() => Date.now());
  const handles = new Map<string, ResourceHandle>();

  const keyOf = (handle: ResourceHandle) => `${handle.kind}:${handle.id}`;

  function take(kind: ReleaseResourceKind): ResourceHandle[] {
    return [...handles.values()]
      .filter((handle) => handle.kind === kind)
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  return {
    register(handle) {
      const key = keyOf(handle);
      const existing = handles.get(key);
      if (existing) void existing.close();
      handles.set(key, handle);
    },
    count(kind) {
      if (!kind) return handles.size;
      return [...handles.values()].filter((handle) => handle.kind === kind).length;
    },
    liveIds() {
      return [...handles.values()].map(keyOf);
    },
    async releaseAll(reason) {
      const startedAt = now();
      const scope = new Set(REASON_SCOPE[reason]);
      const released: string[] = [];
      const timedOut: string[] = [];
      const failed: string[] = [];

      const orderedKinds = RELEASE_ORDER.filter((kind) => scope.has(kind));
      const selected = orderedKinds.flatMap((kind) => take(kind));

      for (const handle of selected) {
        const key = keyOf(handle);
        // 先摘除注册，保证 close 抛错/超时也不会让泄漏计数虚高。
        handles.delete(key);
        const remainingMs = Math.max(0, deadlineMs - (now() - startedAt));
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve(handle.close()),
            new Promise<void>((_, reject) => {
              timer = setTimeout(() => reject(new Error("release_timeout")), remainingMs);
            }),
          ]);
          released.push(key);
          options.onReleased?.(handle, reason);
        } catch (error) {
          if (error instanceof Error && error.message === "release_timeout") {
            timedOut.push(key);
          } else {
            failed.push(key);
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      const elapsedMs = now() - startedAt;
      return {
        reason,
        released,
        elapsedMs,
        withinDeadline: timedOut.length === 0 && elapsedMs <= deadlineMs,
        timedOut,
        remaining: handles.size,
        failed,
      };
    },
  };
}

export interface SoakCycleResult {
  cycle: number;
  elapsedMs: number;
  withinDeadline: boolean;
  remainingAfterRelease: number;
}

export interface SoakReport {
  cycles: number;
  /** 50 次启停中超过 1 s 预算或仍有句柄残留的轮次。 */
  violations: SoakCycleResult[];
  /** 全部轮次结束后仍注册着的句柄数（泄漏口径）。 */
  leakedHandles: number;
  maxElapsedMs: number;
  passed: boolean;
}

/**
 * 连续启停压测：每轮 start() 注册资源 → releaseAll("camera_off" | "node_stop") 释放。
 * 只驱动注册表与计时，真实句柄由调用方在 start() 内注册。
 */
export async function runStartStopSoak(params: {
  cycles?: number;
  reason?: ReleaseReason;
  start: (cycle: number) => void;
  manager?: ResourceReleaseManager;
  now?: () => number;
}): Promise<SoakReport> {
  const cycles = params.cycles ?? RESOURCE_SOAK_CYCLES;
  const reason = params.reason ?? "camera_off";
  const manager = params.manager ?? createResourceReleaseManager({ now: params.now });
  const violations: SoakCycleResult[] = [];
  let maxElapsedMs = 0;

  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    params.start(cycle);
    const report = await manager.releaseAll(reason);
    maxElapsedMs = Math.max(maxElapsedMs, report.elapsedMs);
    const remainingAfterRelease = manager.count();
    const result: SoakCycleResult = {
      cycle,
      elapsedMs: report.elapsedMs,
      withinDeadline: report.withinDeadline,
      remainingAfterRelease,
    };
    if (!report.withinDeadline || remainingAfterRelease !== 0) violations.push(result);
  }

  const leakedHandles = manager.count();
  return {
    cycles,
    violations,
    leakedHandles,
    maxElapsedMs,
    passed: violations.length === 0 && leakedHandles === 0,
  };
}