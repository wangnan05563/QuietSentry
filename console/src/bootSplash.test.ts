// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SPLASH_MARKUP = '<div id="boot-splash" class=""></div>';

async function loadBootSplash() {
  vi.resetModules();
  return import("./bootSplash");
}

describe("启动过渡层", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = SPLASH_MARKUP;
    vi.spyOn(performance, "now").mockReturnValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("启动很快时补足最短可见时长，启动本来就慢时立即淡出", async () => {
    const { resolveSplashDelay, SPLASH_MIN_VISIBLE_MS } = await loadBootSplash();
    expect(resolveSplashDelay(0)).toBe(SPLASH_MIN_VISIBLE_MS);
    expect(resolveSplashDelay(SPLASH_MIN_VISIBLE_MS - 120)).toBe(120);
    expect(resolveSplashDelay(SPLASH_MIN_VISIBLE_MS)).toBe(0);
    expect(resolveSplashDelay(5000)).toBe(0);
    expect(resolveSplashDelay(Number.NaN)).toBe(0);
    expect(resolveSplashDelay(-1)).toBe(0);
  });

  it("首帧后按最短时长淡出并在动画结束后移除节点", async () => {
    const { dismissBootSplash, SPLASH_MIN_VISIBLE_MS, SPLASH_FADE_MS } = await loadBootSplash();
    dismissBootSplash();
    const splash = document.getElementById("boot-splash");
    expect(splash).not.toBeNull();

    vi.advanceTimersByTime(SPLASH_MIN_VISIBLE_MS - 1);
    expect(splash?.classList.contains("is-leaving")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(splash?.classList.contains("is-leaving")).toBe(true);

    vi.advanceTimersByTime(SPLASH_FADE_MS - 1);
    expect(document.getElementById("boot-splash")).not.toBeNull();

    vi.advanceTimersByTime(1);
    expect(document.getElementById("boot-splash")).toBeNull();
  });

  it("启动耗时已超过最短时长时不再额外等待", async () => {
    vi.spyOn(performance, "now").mockReturnValue(1200);
    const { dismissBootSplash } = await loadBootSplash();
    dismissBootSplash();
    vi.advanceTimersByTime(0);
    expect(document.getElementById("boot-splash")?.classList.contains("is-leaving")).toBe(true);
  });

  it("窗口显示晚于首帧时仍保证过渡画面被看到", async () => {
    vi.spyOn(performance, "now").mockReturnValue(5000);
    const { dismissBootSplash } = await loadBootSplash();
    dismissBootSplash({ minAfterReadyMs: 380 });
    const splash = document.getElementById("boot-splash");
    vi.advanceTimersByTime(379);
    expect(splash?.classList.contains("is-leaving")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(splash?.classList.contains("is-leaving")).toBe(true);
  });

  it("重复调用保持幂等，不会残留节点或抛错", async () => {
    const { dismissBootSplash, SPLASH_MIN_VISIBLE_MS, SPLASH_FADE_MS } = await loadBootSplash();
    expect(() => {
      dismissBootSplash();
      dismissBootSplash();
    }).not.toThrow();
    vi.advanceTimersByTime(SPLASH_MIN_VISIBLE_MS + SPLASH_FADE_MS);
    expect(document.getElementById("boot-splash")).toBeNull();
  });

  it("页面没有过渡层时直接放行", async () => {
    document.body.innerHTML = "";
    const { dismissBootSplash } = await loadBootSplash();
    expect(() => dismissBootSplash()).not.toThrow();
  });

  it("兜底计时器到点强制移除过渡层", async () => {
    const { installBootSplashWatchdog } = await loadBootSplash();
    installBootSplashWatchdog(1000);
    vi.advanceTimersByTime(999);
    expect(document.getElementById("boot-splash")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(document.getElementById("boot-splash")).toBeNull();
  });

  it("兜底计时器不会打扰已经开始的淡出流程", async () => {
    const { dismissBootSplash, installBootSplashWatchdog, SPLASH_MIN_VISIBLE_MS, SPLASH_FADE_MS } =
      await loadBootSplash();
    installBootSplashWatchdog(1000);
    dismissBootSplash();
    vi.advanceTimersByTime(SPLASH_MIN_VISIBLE_MS + SPLASH_FADE_MS);
    expect(document.getElementById("boot-splash")).toBeNull();
    expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
  });

  it("系统开启减少动效时立即移除，不做淡出", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        onchange: null,
        dispatchEvent: () => false,
      }),
    });
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
    const { dismissBootSplash, SPLASH_MIN_VISIBLE_MS } = await loadBootSplash();
    dismissBootSplash();
    vi.advanceTimersByTime(SPLASH_MIN_VISIBLE_MS);
    vi.advanceTimersByTime(1);
    expect(document.getElementById("boot-splash")).toBeNull();
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  });
});
