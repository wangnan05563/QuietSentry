import { afterEach, describe, expect, it, vi } from "vitest";
import { readViewFromHash } from "./App";

describe("readViewFromHash", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("合法 hash 返回对应视图", () => {
    expect(readViewFromHash("#events")).toBe("events");
    expect(readViewFromHash("#devices")).toBe("devices");
    expect(readViewFromHash("#settings")).toBe("settings");
    expect(readViewFromHash("#update")).toBe("update");
    expect(readViewFromHash("#monitor")).toBe("monitor");
    expect(readViewFromHash("#ai")).toBe("ai");
  });

  it("无 hash 回退到监控页", () => {
    expect(readViewFromHash("")).toBe("monitor");
    expect(readViewFromHash("#")).toBe("monitor");
  });

  it("非法 hash 回退到监控页", () => {
    expect(readViewFromHash("#unknown")).toBe("monitor");
    expect(readViewFromHash("#/../evil")).toBe("monitor");
  });

  it("默认读取当前页面的 location.hash", () => {
    vi.stubGlobal("window", { location: { hash: "#events" } });
    expect(readViewFromHash()).toBe("events");
    vi.stubGlobal("window", { location: { hash: "#nope" } });
    expect(readViewFromHash()).toBe("monitor");
  });
});
