// @vitest-environment jsdom
import { act, createRef } from "react";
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
  it("读屏名称只放 label，功能说明走 aria-describedby", () => {
    const container = mount(<IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" />);
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("保存快照");
    expect(button.textContent).toBe("保存快照");
    expect(button.querySelector("svg")).toBeTruthy();

    const descriptionId = button.getAttribute("aria-describedby")!;
    const description = document.getElementById(descriptionId);
    expect(description?.textContent).toBe("保存当前画面到本机");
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

  it("busy 保持可聚焦与 aria-busy，但拦截重复触发", () => {
    const onClick = vi.fn();
    const container = mount(
      <IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" busy onClick={onClick} />,
    );
    const button = container.querySelector("button")!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(container.textContent).toContain("保存快照进行中");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClick).not.toHaveBeenCalled();
  });

  it("指针按下只在主键起涟漪，键盘激活也能反馈", () => {
    const onClick = vi.fn();
    const container = mount(
      <IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" onClick={onClick} />,
    );
    const button = container.querySelector("button")!;

    act(() => {
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2, clientX: 10, clientY: 10 }));
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 1, clientX: 10, clientY: 10 }));
    });
    expect(container.querySelector(".ui-icon-button__ripple")).toBeNull();

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".ui-icon-button__ripple")).toBeTruthy();
  });

  it("reduce-motion 下完全不渲染涟漪", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      const container = mount(<IconButton icon={Camera} label="保存快照" description="保存当前画面到本机" />);
      act(() => {
        container
          .querySelector("button")!
          .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      });
      expect(container.querySelector(".ui-icon-button__ripple")).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  it("转发 ref，便于弹窗焦点回归", () => {
    const ref = createRef<HTMLButtonElement>();
    const container = mount(<IconButton ref={ref} icon={Camera} label="关闭" description="关闭当前对话框" />);
    expect(ref.current).toBe(container.querySelector("button"));
  });
});
