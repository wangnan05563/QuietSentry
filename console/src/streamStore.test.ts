import { describe, expect, it } from "vitest";
import { fallbackStream, streamProfile } from "./streamStore";

describe("T06715 主/子码流", () => {
  it("主码流为 720p25，子码流为 480p15", () => {
    expect(streamProfile("main").resolution).toBe("1280×720");
    expect(streamProfile("main").fps).toBe(25);
    expect(streamProfile("sub").resolution).toBe("640×480");
    expect(streamProfile("sub").fps).toBe(15);
  });

  it("主码流首帧失败回退子码流", () => {
    expect(fallbackStream("main", true)).toBe("sub");
    expect(fallbackStream("main", false)).toBe("main");
    expect(fallbackStream("sub", true)).toBe("sub");
  });
});
