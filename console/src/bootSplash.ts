const SPLASH_ID = "boot-splash";

/** 过渡层最短可见时长：低于这个值肉眼只看到闪一下，反而更像卡顿。 */
export const SPLASH_MIN_VISIBLE_MS = 560;

/** 与 index.html 里 #boot-splash 的 opacity 过渡时长一致。 */
export const SPLASH_FADE_MS = 280;

/** 兜底：渲染异常或 rAF 被节流时，最多让过渡层停留这么久。 */
export const SPLASH_HARD_CAP_MS = 3200;

let released = false;

/**
 * 计算过渡层还需要停留多久：启动很快时补足最短时长，启动本来就慢时立即淡出。
 */
export function resolveSplashDelay(elapsedMs: number, minVisibleMs = SPLASH_MIN_VISIBLE_MS): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return 0;
  return Math.max(0, minVisibleMs - elapsedMs);
}

function reduceMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 主界面完成首帧后调用：淡出并移除过渡层（幂等）。
 *
 * minAfterReadyMs 用于「窗口显示得比页面首帧晚」的情况：整个启动很快时靠它保证
 * 过渡画面至少被看到一小会儿，不会一显示就消失。
 */
export function dismissBootSplash(
  options: { minVisibleMs?: number; fadeMs?: number; minAfterReadyMs?: number } = {},
): void {
  if (released) return;
  const element = document.getElementById(SPLASH_ID);
  if (!element) {
    released = true;
    return;
  }
  released = true;

  const minVisibleMs = options.minVisibleMs ?? SPLASH_MIN_VISIBLE_MS;
  const fadeMs = options.fadeMs ?? (reduceMotion() ? 0 : SPLASH_FADE_MS);
  const minAfterReadyMs = options.minAfterReadyMs ?? 0;
  const delay = Math.max(resolveSplashDelay(performance.now(), minVisibleMs), minAfterReadyMs);

  window.setTimeout(() => {
    element.classList.add("is-leaving");
    window.setTimeout(() => element.remove(), fadeMs);
  }, delay);
}

/** 立即移除过渡层（兜底用，不做动画）。 */
export function removeBootSplashNow(): void {
  released = true;
  document.getElementById(SPLASH_ID)?.remove();
}

/**
 * 兜底计时器：主界面迟迟没渲染（JS 报错、rAF 被隐藏窗口节流）时也要放行界面。
 */
export function installBootSplashWatchdog(timeoutMs = SPLASH_HARD_CAP_MS): void {
  if (typeof window === "undefined") return;
  window.setTimeout(() => {
    if (!released) removeBootSplashNow();
  }, timeoutMs);
}
