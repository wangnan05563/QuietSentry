import { describe, expect, it } from "vitest";
import { evaluateResources, evaluateStability } from "./resourceGuard";

describe("four-stream resource guard", () => {
  it("四路在预算内通过", () => {
    const verdict = evaluateResources({ cpuPercent: 10, workingSetMb: 420, streamCount: 4 });
    expect(verdict.level).toBe("ok");
    expect(verdict.actions).toHaveLength(0);
  });

  it("第五路直接拒绝并降级", () => {
    const verdict = evaluateResources({ cpuPercent: 12, workingSetMb: 500, streamCount: 5 });
    expect(verdict.level).toBe("degraded");
    expect(verdict.actions[0]).toContain("第 5 路");
  });

  it("CPU/内存超预算给出释放动作", () => {
    const verdict = evaluateResources({ cpuPercent: 22, workingSetMb: 720, streamCount: 4 });
    expect(verdict.level).toBe("warn");
    expect(verdict.actions.join("")).toContain("帧率");
    expect(verdict.actions.join("")).toContain("600 MB");
  });

  it("延迟 P95 与最大值门禁", () => {
    expect(evaluateStability([900, 1200, 1400]).pass).toBe(true);
    expect(evaluateStability([1000, 1600, 3200]).pass).toBe(false);
    expect(evaluateStability([]).message).toContain("无直播样本");
  });
});
