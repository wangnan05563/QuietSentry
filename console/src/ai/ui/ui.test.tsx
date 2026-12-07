// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiStateMachine } from "../stateMachine";
import { AiWorkspace } from "./AiWorkspace";
import { AiQuickStatus } from "./AiQuickStatus";
import { FeedbackBar } from "./FeedbackBar";
import { OverlayLayer } from "./OverlayLayer";
import { SceneEditor } from "./SceneEditor";
import type { SceneRule } from "../types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

function scene(patch: Partial<SceneRule> = {}): SceneRule {
  return {
    sceneId: "scene-baby",
    name: "宝宝看护",
    cameraId: "dev-1",
    instruction: "判断宝宝是否在婴儿床内醒来",
    enabled: true,
    version: 1,
    trigger: { events: ["motion"], schedule: [] },
    gate: { objects: ["person"], zones: ["婴儿床"], zoneGrid: [0, 1, 4, 5], minConfidence: 0.4, maxFrames: 4 },
    verify: { instruction: "判断宝宝是否在婴儿床内醒来", negativeExamples: [], outputSchema: "ai_observation_v1" },
    decision: {
      alertWhen: ["baby_awake"],
      uncertainBelow: 0.6,
      cooldownSec: 300,
      severityMap: { baby_awake: "watch" },
    },
    actions: [{ type: "notification", severity: "watch" }],
    privacy: { modelPolicy: "local_only", faceBlur: false, retainDays: 7, audio: false },
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];

function render(ui: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  mounted.push({ root, container });
  return container;
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text));
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button as HTMLButtonElement;
}

afterEach(() => {
  for (const item of mounted.splice(0)) {
    act(() => item.root.unmount());
    item.container.remove();
  }
});

describe("AI 工作区组件", () => {
  it("监控/设置页快捷开关展示隐私与最近分析时间", () => {
    const machine = new AiStateMachine(() => NOW);
    const onToggle = vi.fn();
    const container = render(<AiQuickStatus machine={machine} compact onToggle={onToggle} />);
    expect(container.textContent).toContain("已关闭");
    expect(container.textContent).toContain("本地 · 画面不出局域网");
    expect(container.textContent).toContain("最近分析 尚未分析");
    act(() => buttonByText(container, "开启 AI 值守").click());
    expect(machine.phase).toBe("connecting");
    expect(container.textContent).toContain("连接中");
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it("状态卡从关闭切换到连接中", () => {
    const machine = new AiStateMachine(() => NOW);
    const container = render(
      <AiWorkspace machine={machine} scenes={[scene()]} devices={[{ id: "dev-1", name: "客厅" }]} />,
    );
    expect(container.querySelector(".ai-status-text")?.textContent).toContain("AI 值守已关闭");
    act(() => buttonByText(container, "开启 AI 值守").click());
    expect(container.querySelector(".ai-status-text")?.textContent).toContain("正在连接本地模型");
    expect(container.querySelector(".ai-badge")?.textContent).toBe("连接中");
  });

  it("对话建议可得到结论，写操作出现确认卡", async () => {
    const machine = new AiStateMachine(() => NOW);
    const onConfirm = vi.fn();
    const container = render(
      <AiWorkspace
        machine={machine}
        scenes={[scene()]}
        devices={[{ id: "dev-1", name: "客厅" }]}
        onConfirm={onConfirm}
      />,
    );

    await act(async () => {
      buttonByText(container, "现在客厅有人吗").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("宝宝在婴儿床内");

    await act(async () => {
      buttonByText(container, "创建一个宝宝看护场景").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("确认后才会生效");
    act(() => buttonByText(container, "确认").click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].tool).toBe("draft_scene");
  });

  it("叠层渲染区域框与状态", () => {
    const container = render(
      <OverlayLayer
        boxes={[{ id: "b1", x: 0, y: 0, w: 0.5, h: 0.33, label: "婴儿床", severity: "watch" }]}
        statusText="AI 正在理解画面"
        lastAnalyzedAt={NOW}
        sceneName="宝宝看护"
      />,
    );
    expect(container.querySelectorAll(".ai-box")).toHaveLength(1);
    expect(container.textContent).toContain("婴儿床");
    expect(container.textContent).toContain("最近分析");
    expect(container.textContent).toContain("不代表身份判断");
  });
});

describe("反馈与场景保存", () => {
  it("误报需要选择原因并上报", () => {
    const onSubmit = vi.fn();
    const container = render(
      <FeedbackBar observationId="o1" sceneId="s1" onSubmit={onSubmit} />,
    );
    expect(container.textContent).toContain("这条判断准吗");
    act(() => buttonByText(container, "误报").click());
    act(() => buttonByText(container, "影子/窗帘").click());
    expect(onSubmit).toHaveBeenCalledWith("false_positive", "shadow");
    expect(container.textContent).toContain("已记录误报");
  });

  it("已有合法场景可直接保存并启用", () => {
    const onSave = vi.fn();
    const container = render(
      <SceneEditor devices={[{ id: "dev-1", name: "客厅" }]} scene={scene({ enabled: false })} onSave={onSave} />,
    );
    act(() => buttonByText(container, "保存并启用").click());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].enabled).toBe(true);
    expect(container.textContent).toContain("已保存并启用");
  });

  it("区域按钮可切换选中态", () => {
    const onSave = vi.fn();
    const container = render(
      <SceneEditor devices={[{ id: "dev-1", name: "客厅" }]} scene={scene({ enabled: false })} onSave={onSave} />,
    );
    const cell = container.querySelector('[aria-label="区域 2"]') as HTMLButtonElement;
    expect(cell.getAttribute("aria-pressed")).toBe("false");
    act(() => cell.click());
    expect(cell.getAttribute("aria-pressed")).toBe("true");
  });

  it("模板快速填充时间计划与动作", () => {
    const onSave = vi.fn();
    const container = render(<SceneEditor devices={[{ id: "dev-1", name: "客厅" }]} onSave={onSave} />);
    act(() => buttonByText(container, "宝宝看护").click());

    expect((container.querySelector('[aria-label="时间段 1 开始"]') as HTMLInputElement).value).toBe("20:00");
    expect(container.querySelector('[aria-label="通知级别"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="截图保留天数"]')).not.toBeNull();
    expect(buttonByText(container, "保存并启用").disabled).toBe(false);
  });

  it("可添加时间段并切换星期", () => {
    const onSave = vi.fn();
    const container = render(
      <SceneEditor
        devices={[{ id: "dev-1", name: "客厅" }]}
        scene={scene({ trigger: { events: ["motion"], schedule: [] } })}
        onSave={onSave}
      />,
    );
    expect(container.querySelectorAll('input[type="time"]')).toHaveLength(0);
    act(() => buttonByText(container, "添加时间段").click());
    expect(container.querySelectorAll('input[type="time"]')).toHaveLength(2);
    const monday = container.querySelector('[aria-label="周一"]') as HTMLButtonElement;
    expect(monday.getAttribute("aria-pressed")).toBe("true");
    act(() => monday.click());
    expect(monday.getAttribute("aria-pressed")).toBe("false");
  });

  it("动作配置可增加证据截图", () => {
    const onSave = vi.fn();
    const container = render(
      <SceneEditor devices={[{ id: "dev-1", name: "客厅" }]} scene={scene({ enabled: false })} onSave={onSave} />,
    );
    const snapshotToggle = [...container.querySelectorAll('input[type="checkbox"]')].find((input) =>
      input.parentElement?.textContent?.includes("保存证据截图"),
    ) as HTMLInputElement;
    expect(snapshotToggle.checked).toBe(false);
    act(() => snapshotToggle.click());
    expect(snapshotToggle.checked).toBe(true);
    expect(container.querySelector('[aria-label="截图保留天数"]')).not.toBeNull();
  });
});
