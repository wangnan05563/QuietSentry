import { describe, expect, it } from "vitest";
import {
  buildDailySummary,
  DAILY_SUMMARY_DISMISSED_KEY,
  DAILY_SUMMARY_LAST_KEY,
  DAILY_SUMMARY_PREFS_KEY,
  DEFAULT_DAILY_SUMMARY_PREFS,
  loadDailySummaryPrefs,
  loadDismissedSummaryDate,
  loadLastSummaryDate,
  localDayKey,
  normalizeSummaryTime,
  saveDailySummaryPrefs,
  saveDismissedSummaryDate,
  saveLastSummaryDate,
  shouldGenerateScheduledSummary,
} from "./dailySummary";
import type { KeyValueStorage } from "./persistence";
import type { AiFeedback, Observation } from "./types";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const NOW = new Date(2026, 11, 18, 20, 5, 0).getTime();
const TODAY = new Date(2026, 11, 18, 9, 0, 0).getTime();
const YESTERDAY = new Date(2026, 11, 17, 23, 0, 0).getTime();

function obs(partial: Partial<Observation> & Pick<Observation, "id" | "eventId" | "severity">): Observation {
  return {
    sceneId: "scene-1",
    sceneVersion: 1,
    modelId: "local",
    summary: "宝宝很乖，表现优秀",
    labels: ["person"],
    confidence: 0.9,
    state: "stored",
    uncertain: false,
    evidenceFrames: [],
    latencyMs: 100,
    costCny: 0,
    createdAt: TODAY + Number(partial.id.replace(/\D/g, "")) * 1000,
    ...partial,
  };
}

function fb(observationId: string, type: AiFeedback["type"]): AiFeedback {
  return {
    id: `fb-${observationId}`,
    observationId,
    sceneId: "scene-1",
    type,
    createdAt: TODAY,
  };
}

describe("dailySummary", () => {
  it("汇总当日事件、AI 确认/不确定/误报与设备健康，并排除跨日数据", () => {
    const summary = buildDailySummary({
      now: NOW,
      events: [
        { id: 1, occurredAtMs: TODAY },
        { id: 2, occurredAtMs: TODAY + 1000 },
        { id: 3, occurredAtMs: YESTERDAY },
      ],
      observations: [
        obs({
          id: "obs-1",
          eventId: "1",
          severity: "urgent",
          evidenceFrames: [
            { index: 0, atMs: 0, purpose: "during", hash: "h1", ref: "data:image/jpeg;base64,AAA" },
            { index: 1, atMs: 100, purpose: "post", hash: "h2", ref: "frames/2.jpg" },
          ],
        }),
        obs({ id: "obs-2", eventId: "2", severity: "watch", uncertain: true }),
        obs({ id: "obs-3", eventId: "1", severity: "info" }),
        obs({ id: "obs-4", eventId: "2", severity: "watch" }),
        obs({ id: "obs-5", eventId: "3", severity: "urgent", createdAt: YESTERDAY }),
      ],
      feedback: [fb("obs-3", "false_positive"), fb("obs-1", "correct")],
      devices: [
        { id: 1, name: "门口", state: "online" },
        { id: 2, name: "客厅", state: "online" },
        { id: 3, name: "后院", state: "offline" },
        { id: 4, name: "车库", state: "auth_expired" },
      ],
    });

    expect(summary.date).toBe("2026-12-18");
    expect(summary.localOnly).toBe(true);
    expect(summary.eventCount).toBe(2);
    expect(summary.aiConfirmed).toBe(2);
    expect(summary.aiUncertain).toBe(1);
    expect(summary.falsePositive).toBe(1);
    expect(summary.deviceHealth).toEqual({
      total: 4,
      online: 2,
      offline: 1,
      attention: 1,
      offlineNames: ["后院"],
    });
    expect(summary.text).toContain("今日事件 2 条");
    expect(summary.text).toContain("AI 确认 2 条");
    expect(summary.text).toContain("设备在线 2/4");
  });

  it("最值得看三条按严重度与确认状态排序，排除误报，每条带证据且不输出评价性原文", () => {
    const summary = buildDailySummary({
      now: NOW,
      events: [{ id: 1, occurredAtMs: TODAY }],
      observations: [
        obs({ id: "obs-1", eventId: "1", severity: "info" }),
        obs({
          id: "obs-2",
          eventId: "1",
          severity: "watch",
          evidenceFrames: [
            { index: 0, atMs: 0, purpose: "during", hash: "h1", ref: "data:image/jpeg;base64,AAA" },
          ],
        }),
        obs({ id: "obs-3", eventId: "1", severity: "urgent" }),
        obs({ id: "obs-4", eventId: "1", severity: "watch", uncertain: true }),
        obs({ id: "obs-5", eventId: "1", severity: "info" }),
      ],
      feedback: [fb("obs-1", "false_positive")],
      devices: [],
    });

    expect(summary.topItems.map((item) => item.observationId)).toEqual([
      "obs-3",
      "obs-2",
      "obs-4",
    ]);
    expect(summary.topItems[1].evidence).toEqual({
      observationId: "obs-2",
      eventId: "1",
      frameCount: 1,
      thumbnailDataUrl: "data:image/jpeg;base64,AAA",
      frameRefs: [],
    });
    expect(summary.text).not.toContain("宝宝");
    expect(summary.text).not.toContain("优秀");
    for (const item of summary.topItems) {
      expect(item.text).not.toContain("宝宝");
      expect(item.text).not.toContain("优秀");
      expect(item.evidence.eventId).toBe("1");
    }
  });

  it("无 AI 观察时给出空重点列表而非伪造条目", () => {
    const summary = buildDailySummary({
      now: NOW,
      events: [{ id: 9, occurredAtMs: TODAY }],
      observations: [],
      feedback: [],
      devices: [{ id: 1, state: "offline" }],
    });
    expect(summary.topItems).toEqual([]);
    expect(summary.aiConfirmed).toBe(0);
    expect(summary.eventCount).toBe(1);
    expect(summary.deviceHealth.offline).toBe(1);
  });

  it("偏好设置校验时间格式并持久化，支持关闭", () => {
    const storage = memoryStorage();
    expect(loadDailySummaryPrefs(storage)).toEqual(DEFAULT_DAILY_SUMMARY_PREFS);
    expect(normalizeSummaryTime("25:99")).toBe("20:00");
    expect(normalizeSummaryTime("07:30")).toBe("07:30");
    saveDailySummaryPrefs({ enabled: false, time: "21:15" }, storage);
    expect(JSON.parse(storage.data.get(DAILY_SUMMARY_PREFS_KEY)!)).toEqual({
      enabled: false,
      time: "21:15",
    });
    expect(loadDailySummaryPrefs(storage)).toEqual({ enabled: false, time: "21:15" });
  });

  it("到达设定时间且当天未生成才触发定时摘要，关闭后不触发", () => {
    const before = new Date(2026, 11, 18, 19, 59, 0).getTime();
    const after = new Date(2026, 11, 18, 20, 0, 0).getTime();
    const prefs = { enabled: true, time: "20:00" };
    expect(shouldGenerateScheduledSummary(before, prefs, null)).toBe(false);
    expect(shouldGenerateScheduledSummary(after, prefs, null)).toBe(true);
    expect(shouldGenerateScheduledSummary(after, prefs, localDayKey(after))).toBe(false);
    expect(shouldGenerateScheduledSummary(after, prefs, "2026-12-17")).toBe(true);
    expect(shouldGenerateScheduledSummary(after, { enabled: false, time: "20:00" }, null)).toBe(false);
  });

  it("记录最后生成日期与当日关闭状态", () => {
    const storage = memoryStorage();
    expect(loadLastSummaryDate(storage)).toBeNull();
    saveLastSummaryDate("2026-12-18", storage);
    expect(storage.data.get(DAILY_SUMMARY_LAST_KEY)).toBe("2026-12-18");
    expect(loadLastSummaryDate(storage)).toBe("2026-12-18");

    saveDismissedSummaryDate("2026-12-18", storage);
    expect(storage.data.get(DAILY_SUMMARY_DISMISSED_KEY)).toBe("2026-12-18");
    expect(loadDismissedSummaryDate(storage)).toBe("2026-12-18");
    saveDismissedSummaryDate(null, storage);
    expect(loadDismissedSummaryDate(storage)).toBeNull();
  });
});