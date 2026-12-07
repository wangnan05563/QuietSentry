import { describe, expect, it } from "vitest";
import {
  clipFailureText,
  clipPartWindow,
  clipTotalSeconds,
  combinedClipTime,
  initialClipParts,
  seekOnClipTimeline,
} from "./clipPlayer";

describe("clipPlayer", () => {
  it("builds prev then main and clamps prelude to five seconds", () => {
    const parts = initialClipParts(15);
    expect(parts).toEqual([
      { part: "prev", durationSeconds: 5 },
      { part: "main", durationSeconds: 12 },
    ]);
    expect(clipTotalSeconds(parts)).toBe(17);
  });

  it("uses main only when the device has no prev segment", () => {
    expect(initialClipParts(0)).toEqual([{ part: "main", durationSeconds: 12 }]);
    expect(initialClipParts(Number.NaN)).toEqual([{ part: "main", durationSeconds: 12 }]);
    expect(initialClipParts(0, 30)).toEqual([{ part: "main", durationSeconds: 30 }]);
  });

  it("maps combined time to the active part and local seek position", () => {
    const parts = initialClipParts(5);
    expect(seekOnClipTimeline(parts, 0)).toEqual({ index: 0, localSeconds: 0 });
    expect(seekOnClipTimeline(parts, 3.4)).toEqual({ index: 0, localSeconds: 3.4 });
    expect(seekOnClipTimeline(parts, 7)).toEqual({ index: 1, localSeconds: 2 });
    expect(seekOnClipTimeline(parts, 999)).toEqual({ index: 1, localSeconds: 12 });
    expect(seekOnClipTimeline(parts, -1)).toEqual({ index: 0, localSeconds: 0 });
  });

  it("maps a part-local time back to the combined timeline", () => {
    const parts = initialClipParts(5);
    expect(combinedClipTime(parts, 0, 2)).toBe(2);
    expect(combinedClipTime(parts, 1, 2)).toBe(7);
    expect(combinedClipTime(parts, 1, 99)).toBe(17);
    expect(combinedClipTime([], 0, 0)).toBe(0);
  });

  it("plays only the requested tail of a full prev segment", () => {
    expect(clipPartWindow("prev", 29.9, 2.4)).toEqual({
      durationSeconds: 2.4,
      startOffset: 27.5,
    });
    expect(clipPartWindow("prev", 1.2, 5)).toEqual({ durationSeconds: 1.2, startOffset: 0 });
    expect(clipPartWindow("main", 12, 12)).toEqual({ durationSeconds: 12, startOffset: 0 });
    const deepMain = clipPartWindow("main", 29.873, 30, 10.254);
    expect(deepMain.startOffset).toBeCloseTo(10.254);
    expect(deepMain.durationSeconds).toBeCloseTo(19.619);
  });

  it("turns common device failures into actionable hints", () => {
    expect(clipFailureText(new Error("读取片段失败：设备返回 HTTP 401；token expired"))).toContain(
      "请重新配对设备",
    );
    expect(clipFailureText(new Error("读取片段失败：设备返回 HTTP 404"))).toContain("尚未完成收尾");
    expect(clipFailureText(new Error("设备返回的内容不是可识别的 MP4（缺少 ftyp 文件头）"))).toContain(
      "片段损坏",
    );
    expect(clipFailureText(new Error("无法连接设备：curl timeout"))).toContain("检查设备在线状态");
    expect(clipFailureText(new Error("未知设备错误"))).toBe("未知设备错误");
  });
});
