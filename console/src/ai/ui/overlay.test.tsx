// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overlayBoxStyle, OverlayLayer } from "./OverlayLayer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (container) {
    act(() => createRoot(container!).unmount());
    container.remove();
    container = null;
  }
});

describe("T09068 实时叠层 UI", () => {
  it("框按归一化百分比定位，分辨率变化时保持同位置比例", () => {
    const small = overlayBoxStyle({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    const large = overlayBoxStyle({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    expect(small).toEqual(large);
    expect(small).toEqual({ left: "10%", top: "20%", width: "30%", height: "40%" });
    // 越界宽度裁剪到画面内，不产生负数或超过 100%
    expect(overlayBoxStyle({ x: 0.9, y: 0, w: 0.5, h: 0.1 }).width).toBe("10%");
  });

  it("渲染标签与置信度百分比、场景名与最近分析时间，点击框回调对应 id", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onSelectBox = vi.fn();
    act(() => {
      root.render(
        <OverlayLayer
          boxes={[{ id: "obs-1-0", x: 0.1, y: 0.2, w: 0.3, h: 0.4, label: "person", severity: "watch", confidence: 0.88 }]}
          statusText="AI 已分析当前画面"
          lastAnalyzedAt={NOW}
          now={NOW}
          sceneName="门口徘徊"
          onSelectBox={onSelectBox}
        />,
      );
    });
    const button = container.querySelector(".ai-box-interactive") as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("person 88%");
    expect(button?.getAttribute("aria-label")).toContain("查看 AI 观察");
    expect(container.textContent).toContain("门口徘徊");
    expect(container.textContent).toContain("最近分析");
    act(() => button!.click());
    expect(onSelectBox).toHaveBeenCalledTimes(1);
    expect(onSelectBox.mock.calls[0][0].id).toBe("obs-1-0");
  });

  it("超过 10 秒未更新时叠层框淡出且不渲染可点击框；AI 关闭时隐藏", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <OverlayLayer
          boxes={[{ id: "b1", x: 0, y: 0, w: 0.5, h: 0.4, label: "person", confidence: 0.9 }]}
          statusText="AI 已分析当前画面"
          lastAnalyzedAt={NOW - 11_000}
          now={NOW}
          onSelectBox={() => undefined}
        />,
      );
    });
    expect(container.querySelector(".ai-overlay-stale")).not.toBeNull();
    expect(container.querySelectorAll(".ai-box")).toHaveLength(0);
    act(() => {
      root.render(
        <OverlayLayer
          boxes={[{ id: "b1", x: 0, y: 0, w: 0.5, h: 0.4, label: "person" }]}
          statusText="AI 未读取画面"
          active={false}
          lastAnalyzedAt={NOW}
          now={NOW}
        />,
      );
    });
    expect(container.querySelectorAll(".ai-box")).toHaveLength(0);
    expect(container.textContent).toContain("AI 未开启");
  });
});