import { describe, expect, it } from "vitest";
import {
  RESOURCE_RELEASE_DEADLINE_MS,
  RESOURCE_SOAK_CYCLES,
  createResourceReleaseManager,
  runStartStopSoak,
} from "./resourceRelease";

function registerAll(manager: ReturnType<typeof createResourceReleaseManager>, order: string[], counters: { closed: number }) {
  const add = (kind: "viewer" | "camera" | "httpListener" | "httpsListener" | "mdns", id: string) => {
    manager.register({
      kind,
      id,
      close: () => {
        order.push(kind);
        counters.closed += 1;
      },
    });
  };
  add("viewer", "v1");
  add("camera", "cam0");
  add("httpListener", "8081");
  add("httpsListener", "8443");
  add("mdns", "_quietsentry._tcp");
}

describe("resourceRelease 资源快速释放（NFR-PCM-11）", () => {
  it("关闭摄像头只释放相机句柄，节点端口与 mDNS 保持监听", async () => {
    const manager = createResourceReleaseManager();
    const order: string[] = [];
    const counters = { closed: 0 };
    registerAll(manager, order, counters);

    const report = await manager.releaseAll("camera_off");

    expect(report.reason).toBe("camera_off");
    expect(report.released).toEqual(["camera:cam0"]);
    expect(report.withinDeadline).toBe(true);
    expect(report.elapsedMs).toBeLessThanOrEqual(RESOURCE_RELEASE_DEADLINE_MS);
    expect(manager.count()).toBe(4);
    expect(manager.count("httpListener")).toBe(1);
    expect(manager.count("mdns")).toBe(1);
  });

  it("停止节点按 观看连接 → 相机 → HTTP/HTTPS 监听 → mDNS 顺序全部释放", async () => {
    const manager = createResourceReleaseManager();
    const order: string[] = [];
    const counters = { closed: 0 };
    registerAll(manager, order, counters);

    const report = await manager.releaseAll("node_stop");

    expect(order).toEqual(["viewer", "camera", "httpListener", "httpsListener", "mdns"]);
    expect(report.released).toHaveLength(5);
    expect(report.remaining).toBe(0);
    expect(report.withinDeadline).toBe(true);
    expect(report.failed).toEqual([]);
  });

  it("某个句柄 close 抛错不阻断其余释放，并记入 failed", async () => {
    const manager = createResourceReleaseManager();
    let cameraClosed = 0;
    manager.register({
      kind: "camera",
      id: "cam0",
      close: () => {
        cameraClosed += 1;
        throw new Error("handle already released");
      },
    });
    manager.register({ kind: "httpListener", id: "8081", close: () => undefined });

    const report = await manager.releaseAll("node_stop");

    expect(report.failed).toEqual(["camera:cam0"]);
    expect(report.released).toEqual(["httpListener:8081"]);
    expect(report.remaining).toBe(0);
    expect(cameraClosed).toBe(1);
  });

  it("超出 1 s 预算的句柄记入 timedOut 且 withinDeadline=false", async () => {
    const manager = createResourceReleaseManager({ deadlineMs: 30 });
    manager.register({ kind: "camera", id: "cam0", close: () => new Promise<void>(() => undefined) });

    const report = await manager.releaseAll("camera_off");

    expect(report.withinDeadline).toBe(false);
    expect(report.timedOut).toEqual(["camera:cam0"]);
    expect(report.released).toEqual([]);
  });

  it("连续启停 50 次无句柄泄漏（每轮 1 s 内完成）", async () => {
    const manager = createResourceReleaseManager();
    const order: string[] = [];
    const counters = { closed: 0 };

    const report = await runStartStopSoak({
      manager,
      reason: "node_stop",
      start: () => registerAll(manager, order, counters),
    });

    expect(report.cycles).toBe(RESOURCE_SOAK_CYCLES);
    expect(report.violations).toEqual([]);
    expect(report.leakedHandles).toBe(0);
    expect(report.maxElapsedMs).toBeLessThanOrEqual(RESOURCE_RELEASE_DEADLINE_MS);
    expect(report.passed).toBe(true);
    expect(counters.closed).toBe(5 * RESOURCE_SOAK_CYCLES);
    expect(manager.count()).toBe(0);
  });
});