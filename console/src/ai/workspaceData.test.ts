import { describe, expect, it, vi } from "vitest";
import { createWorkspaceOrchestrator, eventTimestamp, eventWindow } from "./workspaceData";

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

const events = [
  { id: 1, type: "person", title: "宝宝醒来", deviceId: 1, occurredAt: "今天 09:12", occurredAtMs: new Date(2026, 11, 7, 9, 12).getTime(), confidence: 0.88 },
  { id: 2, type: "motion", title: "门口有人经过", deviceId: 2, occurredAt: "昨天 22:40", occurredAtMs: new Date(2026, 11, 6, 22, 40).getTime(), confidence: 0.71 },
  { id: 3, type: "sound", title: "客厅异响", deviceId: 1, occurredAt: "3 天前 18:00", occurredAtMs: new Date(2026, 11, 4, 18, 0).getTime(), confidence: 0.6 },
];

function orchestrator(canRead = false) {
  return createWorkspaceOrchestrator({
    events,
    scenes: [
      { sceneId: "baby", name: "宝宝看护", enabled: true },
      { sceneId: "door", name: "门口提醒", enabled: false },
    ],
    devices: [
      { id: 1, name: "客厅", state: "online" },
      { id: 2, name: "门口", state: "offline" },
    ],
    onlineCount: 1,
    canReadFrames: () => canRead,
    now: () => NOW,
  });
}

describe("对话数据适配层", () => {
  it("今天/昨天按自然日切窗，不跨天混算", () => {
    const today = eventWindow(0, NOW);
    const yesterday = eventWindow(1, NOW);
    expect(today.label).toBe("今天");
    expect(yesterday.label).toBe("昨天");
    expect(yesterday.to).toBe(today.from);
  });

  it("演示事件的今天/昨天文案按自然日解析，不丢事件", () => {
    const today = eventTimestamp({ occurredAt: "今天 09:12:05" }, NOW);
    const yesterday = eventTimestamp({ occurredAt: "昨天 22:40" }, NOW);
    expect(new Date(today).getHours()).toBe(9);
    expect(new Date(today).getMinutes()).toBe(12);
    expect(new Date(yesterday).getDate()).toBe(6);
    expect(new Date(yesterday).getHours()).toBe(22);
  });

  it("只有展示文案的演示事件不会被今天查询漏掉", async () => {
    const demo = createWorkspaceOrchestrator({
      events: [
        { id: 9, type: "person", title: "演示事件", deviceId: 1, occurredAt: "今天 09:12", confidence: 0.9 },
      ],
      scenes: [],
      devices: [],
      onlineCount: 0,
      canReadFrames: () => false,
      now: () => NOW,
    });
    const reply = await demo.send("今天有哪些事件");
    expect(reply.text).toContain("今天有 1 条事件");
    expect(reply.refs).toEqual(["event:9"]);
  });

  it("注入时钟优先于系统日期，跨天查询仍按演示自然日命中", async () => {
    const demo = createWorkspaceOrchestrator({
      events: [
        { id: 9, type: "person", title: "演示事件", deviceId: 1, occurredAt: "今天 09:12", confidence: 0.9 },
      ],
      scenes: [],
      devices: [],
      onlineCount: 0,
      canReadFrames: () => false,
      now: () => NOW,
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 10, 1, 0, 0));
    try {
      const reply = await demo.send("今天有哪些事件");
      expect(reply.text).toContain("今天有 1 条事件");
      expect(reply.refs).toEqual(["event:9"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("昨天只引用昨天的事件", async () => {
    const reply = await orchestrator().send("昨天有哪些事件");
    expect(reply.text).toContain("昨天有 1 条事件");
    expect(reply.text).toContain("门口有人经过");
    expect(reply.refs).toEqual(["event:2"]);
  });

  it("今天只引用今天的事件", async () => {
    const reply = await orchestrator().send("今天有哪些事件");
    expect(reply.text).toContain("今天有 1 条事件");
    expect(reply.refs).toEqual(["event:1"]);
  });

  it("场景与设备状态来自真实数据", async () => {
    const scenes = await orchestrator().send("查看场景");
    expect(scenes.text).toContain("宝宝看护（已启用）");
    expect(scenes.refs).toContain("scene:door");
    const devices = await orchestrator().send("设备状态");
    expect(devices.text).toContain("共 2 台设备，1 台在线");
  });

  it("AI 关闭时明确不读取实时画面", async () => {
    const reply = await orchestrator(false).send("现在客厅有人吗");
    expect(reply.text).toContain("AI 值守未开启");
    expect(reply.text).toContain("监控与录像不受影响");
    expect(reply.refs).toEqual(["snapshot:live"]);
  });

  it("越界请求走拒绝，不调用工具", async () => {
    const reply = await orchestrator().send("帮我开锁");
    expect(reply.refusal).toBe("high_risk");
    expect(reply.refs).toEqual([]);
  });

  it("有真实观察时对话引用最近判断，不回答“没有记录”", async () => {
    const withObservations = createWorkspaceOrchestrator({
      events,
      scenes: [
        { sceneId: "baby", name: "宝宝看护", enabled: true },
        { sceneId: "door", name: "门口提醒", enabled: false },
      ],
      devices: [{ id: 1, name: "客厅", state: "online" }],
      onlineCount: 1,
      canReadFrames: () => true,
      observations: [
        {
          id: "obs-1-v2",
          eventId: "1",
          sceneId: "baby",
          sceneVersion: 2,
          modelId: "local-vlm",
          summary: "宝宝在婴儿床内坐起",
          labels: ["baby_awake"],
          confidence: 0.82,
          severity: "watch",
          state: "stored",
          uncertain: false,
          evidenceFrames: [],
          latencyMs: 640,
          costCny: 0,
          createdAt: new Date(2026, 11, 7, 9, 13).getTime(),
        },
      ],
      now: () => NOW,
    });
    const latest = await withObservations.send("最近的观察结果是什么");
    expect(latest.text).toContain("宝宝在婴儿床内坐起");
    expect(latest.text).toContain("宝宝看护");
    expect(latest.refs).toContain("observation:obs-1-v2");
    expect(latest.refs).toContain("event:1");

    const live = await withObservations.send("现在客厅有人吗");
    expect(live.text).toContain("宝宝在婴儿床内坐起");
    expect(live.text).toContain("最近一次判断");
  });
});
