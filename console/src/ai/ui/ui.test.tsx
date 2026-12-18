// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiStateMachine } from "../stateMachine";
import { AiWorkspace } from "./AiWorkspace";
import { AiQuickStatus } from "./AiQuickStatus";
import { ChatPanel } from "./ChatPanel";
import { FeedbackBar } from "./FeedbackBar";
import { OverlayLayer } from "./OverlayLayer";
import { SceneEditor } from "./SceneEditor";
import type { Observation, SceneRule } from "../types";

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
  // 图标按钮没有可见文字，优先按 aria-label 匹配，避免隐式依赖 sr-only 文本结构。
  const button = [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? "").startsWith(text) || item.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button as HTMLButtonElement;
}

function setTextarea(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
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
    const container = render(<AiQuickStatus machine={machine} compact onToggle={onToggle} onboardingStorage={{ getItem: () => "1", setItem: () => undefined }} />);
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

  it("最近判断展示真实观察，叠层引用同一时间", () => {
    const machine = new AiStateMachine(() => NOW);
    machine.enable();
    machine.healthOk();
    const observation: Observation = {
      id: "obs-9-v1",
      eventId: "9",
      sceneId: "scene-baby",
      sceneVersion: 1,
      modelId: "local-vlm",
      summary: "宝宝在婴儿床内坐起",
      labels: ["baby_awake"],
      confidence: 0.83,
      severity: "watch",
      state: "stored",
      uncertain: false,
      evidenceFrames: [],
      latencyMs: 520,
      costCny: 0,
      createdAt: NOW,
    };
    const container = render(
      <AiWorkspace
        machine={machine}
        scenes={[scene()]}
        devices={[{ id: "dev-1", name: "客厅" }]}
        observations={[observation]}
        modelLabel="本地 · qwen2.5vl:3b"
      />,
    );
    expect(container.textContent).toContain("宝宝在婴儿床内坐起");
    expect(container.textContent).toContain("83%");
    expect(container.textContent).toContain("本地 · qwen2.5vl:3b");
    expect(container.textContent).toContain("最近分析");
    expect(container.textContent).not.toContain("还没有 AI 判断");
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
        now={NOW}
        sceneName="宝宝看护"
      />,
    );
    expect(container.querySelectorAll(".ai-box")).toHaveLength(1);
    expect(container.textContent).toContain("婴儿床");
    expect(container.textContent).toContain("最近分析");
    expect(container.textContent).toContain("不代表身份判断");
  });

  it("AI 关闭时不渲染叠层框", () => {
    const container = render(
      <OverlayLayer
        boxes={[{ id: "b1", x: 0, y: 0, w: 0.5, h: 0.33, label: "婴儿床" }]}
        statusText="AI 未读取画面"
        active={false}
        lastAnalyzedAt={NOW}
        now={NOW}
      />,
    );
    expect(container.querySelectorAll(".ai-box")).toHaveLength(0);
    expect(container.querySelector(".ai-dot-off")).not.toBeNull();
    expect(container.textContent).toContain("AI 未开启");
  });

  it("超过 10 秒无更新淡出并转为黄色状态点", () => {
    const container = render(
      <OverlayLayer
        boxes={[{ id: "b1", x: 0, y: 0, w: 0.5, h: 0.33, label: "婴儿床" }]}
        statusText="AI 正在理解画面"
        active
        lastAnalyzedAt={NOW - 11_000}
        now={NOW}
      />,
    );
    expect(container.querySelector(".ai-overlay-stale")).not.toBeNull();
    expect(container.querySelector(".ai-dot-warn")).not.toBeNull();
    expect(container.textContent).toContain("超过 10 秒未更新");
  });
});

describe("对话面板", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("证据 chip 可点击打开对应事件", async () => {
    const onSend = vi.fn().mockResolvedValue({ text: "昨天有 1 条宝宝醒来。", refs: ["event:3"] });
    const onOpenRef = vi.fn();
    const container = render(<ChatPanel onSend={onSend} onOpenRef={onOpenRef} />);
    await act(async () => {
      buttonByText(container, "昨天有哪些事件").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const chip = buttonByText(container, "event:3");
    expect(chip.className).toContain("ai-ref-link");
    act(() => chip.click());
    expect(onOpenRef).toHaveBeenCalledWith("event:3");
  });

  it("越界请求展示只读范围提示", async () => {
    const onSend = vi
      .fn()
      .mockResolvedValue({ text: "抱歉，我不能替你开门。", refs: [], refusal: "unsafe_control" });
    const container = render(<ChatPanel onSend={onSend} />);
    await act(async () => {
      buttonByText(container, "现在客厅有人吗").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector(".ai-refusal")?.textContent).toContain("超出了只读范围");
    expect(container.querySelector(".ai-refusal")?.textContent).toContain("unsafe_control");
  });

  it("Enter 发送，Shift+Enter 只换行", async () => {
    const onSend = vi.fn().mockResolvedValue({ text: "收到", refs: [] });
    const container = render(<ChatPanel onSend={onSend} />);
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    setTextarea(textarea, "第一行");
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    });
    expect(onSend).not.toHaveBeenCalled();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toBe("第一行");
  });

  it("流式输出中断时保留已生成内容并提示重试", async () => {
    const onSend = vi.fn(async (_text: string, onChunk: (piece: string) => void) => {
      onChunk("查到一半");
      throw new Error("socket closed");
    });
    const container = render(<ChatPanel onSend={onSend} />);
    await act(async () => {
      buttonByText(container, "现在客厅有人吗").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("查到一半");
    expect(container.textContent).toContain("输出中断");
    expect(buttonByText(container, "发送").disabled).toBe(true);
  });

  it("对话记录写入本地，重新挂载后可恢复", async () => {
    const onSend = vi.fn().mockResolvedValue({ text: "收到", refs: [] });
    const first = render(<ChatPanel onSend={onSend} />);
    await act(async () => {
      buttonByText(first, "现在客厅有人吗").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(first.querySelectorAll(".ai-bubble")).toHaveLength(3);
    expect(localStorage.getItem("qs.ai.chat.v1")).toContain("现在客厅有人吗");

    const second = render(<ChatPanel onSend={onSend} />);
    expect(second.querySelectorAll(".ai-bubble")).toHaveLength(3);
    expect(second.textContent).toContain("现在客厅有人吗");
    expect(second.textContent).toContain("收到");
  });

  it("超过 7 天的本地对话直接丢弃，回到问候", () => {
    localStorage.setItem(
      "qs.ai.chat.v1",
      JSON.stringify({
        at: Date.now() - 8 * 24 * 3600 * 1000,
        bubbles: [
          { id: "u1", role: "user", text: "上周的旧问题", refs: [] },
          { id: "a1", role: "assistant", text: "上周的旧回答", refs: [] },
        ],
      }),
    );
    const container = render(<ChatPanel onSend={vi.fn()} />);
    expect(container.querySelectorAll(".ai-bubble")).toHaveLength(1);
    expect(container.textContent).toContain("我在。可以问家里的实时情况");
    expect(container.textContent).not.toContain("上周的旧回答");
    expect(localStorage.getItem("qs.ai.chat.v1")).not.toContain("上周的旧回答");
  });

  it("清除对话只保留问候，并删除本地记录", async () => {    const onSend = vi.fn().mockResolvedValue({ text: "收到", refs: [] });
    const container = render(<ChatPanel onSend={onSend} />);
    await act(async () => {
      buttonByText(container, "昨天有哪些事件").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelectorAll(".ai-bubble")).toHaveLength(3);

    act(() => buttonByText(container, "清除对话").click());
    expect(container.querySelectorAll(".ai-bubble")).toHaveLength(1);
    const bubbleText = [...container.querySelectorAll(".ai-bubble")].map((item) => item.textContent).join("");
    expect(bubbleText).toContain("我在。可以问家里的实时情况");
    expect(bubbleText).not.toContain("昨天有哪些事件");
    expect(localStorage.getItem("qs.ai.chat.v1")).not.toContain("昨天有哪些事件");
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

  it("已有反馈展示场景统计并可撤销", () => {
    const onSubmit = vi.fn();
    const onUndo = vi.fn();
    const container = render(
      <FeedbackBar
        observationId="o1"
        sceneId="s1"
        existing={{ id: "f1", observationId: "o1", sceneId: "s1", type: "false_positive", reason: "shadow", createdAt: NOW }}
        stats={{ total: 4, correct: 2, falsePositive: 1, missed: 1, falsePositiveRate: 0.25, accuracy: 0.5 }}
        onSubmit={onSubmit}
        onUndo={onUndo}
      />,
    );
    expect(container.textContent).toContain("已记录误报");
    expect(container.textContent).toContain("准确率 50%");
    expect(container.textContent).toContain("误报 1 次");
    act(() => buttonByText(container, "撤销反馈").click());
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("这条判断准吗");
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

  it("场景卡展示已启用状态与版本号", () => {
    const onSave = vi.fn();
    const container = render(
      <SceneEditor
        devices={[{ id: "dev-1", name: "客厅" }]}
        scenes={[scene({ version: 2 })]}
        onSave={onSave}
      />,
    );
    expect(container.textContent).toContain("客厅 · 已启用 · v2");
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
