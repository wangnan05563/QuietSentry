// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Camera } from "lucide-react";
import { IconButton } from "./IconButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!("PointerEvent" in globalThis)) {
  (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent;
}

const roots: Root[] = [];

function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(element);
  });
  return container;
}

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

describe("IconButton", () => {
  it("使用图标作为唯一可见内容，并保留完整读屏名称", () => {
    const container = mount(<IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" />);
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("保存快照：保存当前画面到本机");
    expect(button.textContent).toBe("保存快照");
    expect(button.querySelector("svg")).toBeTruthy();
  });

  it("悬浮后展示名称与功能两行提示", async () => {
    const container = mount(<IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" />);
    const wrap = container.querySelector(".ui-icon-button-wrap")!;
    act(() => {
      wrap.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 380));
    });
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip).toBeTruthy();
    expect(tooltip!.textContent).toContain("保存快照");
    expect(tooltip!.textContent).toContain("保存当前画面到本机");

    act(() => {
      wrap.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("点击触发回调，禁用时不触发", () => {
    const onClick = vi.fn();
    const container = mount(
      <IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" onClick={onClick} />,
    );
    const button = container.querySelector("button")!;
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);

    act(() => {
      roots[0].render(
        <IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" disabled onClick={onClick} />,
      );
    });
    act(() => {
      container.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
