import { describe, expect, it } from "vitest";
import { buildClipManifest, buildPreludePlan, clipPath, concatOrder } from "./clipStore";

describe("T06718 事件片段清单", () => {
  it("构造 main/prev 片段地址并计算总时长", () => {
    const manifest = buildClipManifest(101, 5, 12);
    expect(clipPath(101, "prev")).toBe("/api/clip?id=101&part=prev");
    expect(manifest.endpoints).toHaveLength(2);
    expect(manifest.totalSeconds).toBe(17);
    expect(manifest.preludeComplete).toBe(true);
  });

  it("拒绝非法事件 ID，避免拼出越界地址", () => {
    expect(() => clipPath(0, "main")).toThrow("事件 ID 无效");
    expect(() => buildClipManifest(-1, 5)).toThrow("事件 ID 无效");
  });
});

describe("T06719 前 5 秒拼接", () => {
  it("首分片 1.8 秒时如实给出缺口且不补帧", () => {
    const manifest = buildClipManifest(102, 1.8, 12);
    expect(manifest.preludeSeconds).toBe(1.8);
    expect(manifest.preludeShortfall).toBe(3.2);
    expect(manifest.preludeComplete).toBe(false);
  });

  it("拼接顺序固定前片→主片段", () => {
    const manifest = buildClipManifest(101, 5, 12);
    expect(concatOrder(manifest).map((segment) => segment.part)).toEqual(["prev", "main"]);
  });

  it("拼接计划只取现有前片尾部，5 秒目标不抹平缺口", () => {
    const plan = buildPreludePlan(1.8);
    expect(plan.targetSeconds).toBe(5);
    expect(plan.sourceTailSeconds).toBe(1.8);
    expect(plan.shortfallSeconds).toBe(3.2);
    expect(plan.segments.map((segment) => segment.part)).toEqual(["prev", "main"]);
  });

  it("没有前片时不列 prev 端点，也不伪造 0 秒前片", () => {
    const manifest = buildClipManifest(103, 0, 30);
    expect(manifest.endpoints.map((segment) => segment.part)).toEqual(["main"]);
    expect(manifest.totalSeconds).toBe(30);
    expect(buildPreludePlan(0).segments.map((segment) => segment.part)).toEqual(["main"]);
  });
});
