// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneEditor } from "./SceneEditor";
import { recordSceneSnapshot } from "../sceneStore";
import { buildSceneTemplate } from "../sceneTemplates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();

let mounted: { root: ReturnType<typeof createRoot>; container: HTMLDivElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;
  }
});

function render(node: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted = { root, container };
  return container;
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((item) => (item.textContent ?? "").includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  return button as HTMLButtonElement;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("T09070 场景编辑器 UI", () => {
  it("渲染灵敏度 1–5、冷却 30–1800、仅充电开关并可修改保存", () => {
    const scene = buildSceneTemplate("door", { cameraId: "1", now: NOW });
    const onSave = vi.fn();
    const container = render(<SceneEditor devices={[{ id: "1", name: "门口" }]} scene={scene} onSave={onSave} />);
    expect(container.textContent).toContain("灵敏度");
    expect(container.textContent).toContain("30–1800 秒");
    expect(container.textContent).toContain("仅充电时启用 AI");

    const charge = container.querySelector('input[aria-label="仅充电时启用 AI"]') as HTMLInputElement;
    act(() => {
      charge.click();
    });
    expect(charge.checked).toBe(true);

    const sensitivity = container.querySelector('select[aria-label="灵敏度"]') as HTMLSelectElement;
    act(() => {
      sensitivity.value = "2";
      sensitivity.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("灵敏度（2/5）");

    const cooldown = Array.from(container.querySelectorAll('input[type="number"]')).find((input) => input.getAttribute("max") === "1800") as HTMLInputElement;
    act(() => {
      setInputValue(cooldown, "10");
    });
    expect(container.textContent).toContain("冷却时间需在 30–1800 秒");

    act(() => {
      setInputValue(cooldown, "600");
    });
    act(() => buttonByText(container, "保存并启用").click());
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0];
    expect(saved.chargeOnly).toBe(true);
    expect(saved.gate.sensitivity).toBe(2);
    expect(saved.gate.minConfidence).toBe(0.7);
    expect(saved.decision.cooldownSec).toBe(600);
  });

  it("可在画布点击绘制多边形区域并删除", () => {
    const scene = buildSceneTemplate("door", { cameraId: "1", now: NOW });
    const onSave = vi.fn();
    const container = render(<SceneEditor devices={[{ id: "1", name: "门口" }]} scene={scene} onSave={onSave} />);
    act(() => buttonByText(container, "绘制多边形区域").click());
    const canvas = container.querySelector(".ai-poly-canvas") as SVGSVGElement;
    expect(canvas).not.toBeNull();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    for (const [clientX, clientY] of [[20, 10], [180, 10], [100, 90]]) {
      act(() => {
        canvas.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, clientY }));
      });
    }
    expect(container.textContent).toContain("已点 3 个顶点");
    act(() => buttonByText(container, "完成多边形").click());
    expect(container.textContent).toContain("自定义区域 1");
    expect(container.textContent).toContain("3 个顶点");
    act(() => buttonByText(container, "保存并启用").click());
    const saved = onSave.mock.calls[0][0];
    expect(saved.gate.polygons).toHaveLength(1);
    expect(saved.gate.polygons[0].points[0]).toEqual({ x: 0.1, y: 0.1 });
    expect(saved.gate.polygons[0].points[2]).toEqual({ x: 0.5, y: 0.9 });

    act(() => buttonByText(container, "删除 自定义区域 1").click());
    expect(container.textContent).not.toContain("自定义区域 1");
  });

  it("展示历史版本并可回滚到旧版本", () => {
    localStorage.clear();
    const v1 = buildSceneTemplate("door", { cameraId: "1", now: NOW });
    recordSceneSnapshot(v1);
    const v2 = { ...v1, version: 2, name: "新版门口", instruction: "判断门口是否有人摔倒" };
    const onSave = vi.fn();
    const container = render(<SceneEditor devices={[{ id: "1", name: "门口" }]} scene={v2} onSave={onSave} />);
    expect(container.textContent).toContain("版本历史（当前 v2）");
    expect(container.textContent).toContain("v1 ·");
    act(() => buttonByText(container, "回滚到 v1").click());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].name).toBe(v1.name);
    expect(onSave.mock.calls[0][0].version).toBe(3);
    localStorage.clear();
  });
});