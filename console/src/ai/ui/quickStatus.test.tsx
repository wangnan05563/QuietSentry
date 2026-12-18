// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiStateMachine } from "../stateMachine";
import { AiQuickStatus } from "./AiQuickStatus";
import { FeedbackBar } from "./FeedbackBar";
import { describePrivacyMode, hasCompletedAiOnboarding } from "../privacyStatus";
import { MemoryKeyValueStorage } from "../persistence";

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

describe("T09069 首次开启引导与动态隐私文案", () => {
  it("状态胶囊按模型策略动态显示云端/混合，不再写死本地", () => {
    const machine = new AiStateMachine(() => NOW);
    const cloud = describePrivacyMode([{ privacy: "cloud", enabled: true, kind: "vlm" }]);
    const container = render(<AiQuickStatus machine={machine} compact privacy={cloud} onboardingStorage={new MemoryKeyValueStorage()} />);
    expect(container.textContent).toContain("云端");
    expect(container.textContent).not.toContain("画面不出局域网");
    expect(container.querySelector(".ai-quick-privacy")?.getAttribute("data-privacy-mode")).toBe("cloud");
  });

  it("首次点击开启先展示 1 屏说明，取消不启用，确认后才启用并记住", () => {
    const machine = new AiStateMachine(() => NOW);
    const onToggle = vi.fn();
    const storage = new MemoryKeyValueStorage();
    const cloud = describePrivacyMode([{ privacy: "cloud", enabled: true, kind: "vlm" }]);
    const container = render(<AiQuickStatus machine={machine} privacy={cloud} onToggle={onToggle} onboardingStorage={storage} />);

    act(() => buttonByText(container, "开启 AI 值守").click());
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("读取内容");
    expect(dialog?.textContent).toContain("隐私与模型");
    expect(dialog?.textContent).toContain("关闭影响");
    expect(machine.phase).toBe("off");
    expect(onToggle).not.toHaveBeenCalled();

    act(() => buttonByText(dialog as HTMLElement, "取消").click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(machine.phase).toBe("off");

    act(() => buttonByText(container, "开启 AI 值守").click());
    act(() => buttonByText(container.querySelector('[role="dialog"]') as HTMLElement, "确认并开启").click());
    expect(machine.phase).toBe("connecting");
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(hasCompletedAiOnboarding(storage)).toBe(true);

    // 关闭后再次开启不再弹 1 屏引导
    act(() => buttonByText(container, "停止 AI 值守").click());
    expect(machine.phase).toBe("off");
    act(() => buttonByText(container, "开启 AI 值守").click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(machine.phase).toBe("connecting");
  });

  it("AI 关闭后历史观察反馈只读：不渲染提交/撤销按钮", () => {
    const onSubmit = vi.fn();
    const container = render(
      <FeedbackBar observationId="obs-1" sceneId="door" readOnly onSubmit={onSubmit} onUndo={() => undefined} />,
    );
    expect(container.textContent).toContain("只读");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });
});