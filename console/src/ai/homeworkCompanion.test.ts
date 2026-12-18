import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOMEWORK_REMINDERS,
  HOMEWORK_CONFIG_KEY,
  HomeworkCompanion,
  classifyHomeworkPresence,
  defaultHomeworkConfig,
  isHomeworkScene,
  loadHomeworkConfig,
  normalizeHomeworkConfig,
  type HomeworkCompanionConfig,
} from "./homeworkCompanion";
import type { KeyValueStorage } from "./persistence";
import type { Observation } from "./types";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const T0 = new Date(2026, 11, 18, 16, 0, 0).getTime();
const MIN = 60_000;

function obs(patch: Partial<Observation> = {}): Observation {
  return {
    id: "obs-1",
    eventId: "evt-1",
    sceneId: "scene-homework",
    sceneVersion: 1,
    modelId: "local",
    summary: "书桌状态更新",
    labels: ["child_seated"],
    confidence: 0.9,
    severity: "info",
    state: "stored",
    uncertain: false,
    evidenceFrames: [],
    latencyMs: 100,
    costCny: 0,
    createdAt: T0,
    ...patch,
  };
}

function companion(config: Partial<HomeworkCompanionConfig> = {}, storage = memoryStorage()) {
  let now = T0;
  const instance = new HomeworkCompanion({
    config,
    storage,
    now: () => now,
  });
  return {
    instance,
    storage,
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe("作业陪伴统计与语音提醒（T09075）", () => {
  it("默认配置：离桌阈值 10 分钟、语音提醒关闭、每日上限 3 次", () => {
    const cfg = defaultHomeworkConfig();
    expect(cfg.leaveThresholdMin).toBe(10);
    expect(cfg.voiceEnabled).toBe(false);
    expect(cfg.speakerAuthorized).toBe(false);
    expect(cfg.dailyLimit).toBe(3);
    expect(cfg.reminders).toEqual([...DEFAULT_HOMEWORK_REMINDERS]);
    expect(cfg.enabled).toBe(true);
    expect(cfg.paused).toBe(false);
  });

  it("统计在座时长与离桌次数，重复离桌不重复计数", () => {
    const { instance } = companion();
    instance.ingest(obs({ labels: ["child_seated"] }), T0);
    expect(instance.snapshot(T0 + 5 * MIN).stats.seatedMs).toBe(5 * MIN);
    instance.ingest(obs({ labels: ["child_left_desk"], summary: "孩子离开书桌" }), T0 + 10 * MIN);
    let snap = instance.snapshot(T0 + 10 * MIN);
    expect(snap.stats.seatedMs).toBe(10 * MIN);
    expect(snap.stats.awayCount).toBe(1);
    expect(snap.stats.lastPresence).toBe("away");
    // 同一次离桌的后续观察不重复增加离桌次数。
    instance.ingest(obs({ labels: ["child_left_desk"] }), T0 + 12 * MIN);
    expect(instance.snapshot(T0 + 12 * MIN).stats.awayCount).toBe(1);
    instance.ingest(obs({ labels: ["child_seated"] }), T0 + 15 * MIN);
    expect(instance.snapshot(T0 + 20 * MIN).stats.seatedMs).toBe(15 * MIN);
    instance.ingest(obs({ labels: ["away"] }), T0 + 22 * MIN);
    snap = instance.snapshot(T0 + 22 * MIN);
    expect(snap.stats.awayCount).toBe(2);
  });

  it("离桌达到阈值（默认 10 分钟）才提醒，只提醒一次且不晚于阈值 + 60 秒", () => {
    const { instance } = companion();
    instance.ingest(obs({ labels: ["child_seated"] }), T0);
    instance.ingest(obs({ labels: ["child_left_desk"] }), T0 + 1 * MIN);
    const before = instance.tick(T0 + 10 * MIN + 59_000);
    expect(before.emitted).toBe(false);
    expect(before.reason).toBe("not_due");
    const due = instance.tick(T0 + 11 * MIN);
    expect(due).toMatchObject({
      emitted: true,
      delivery: "push_only",
      text: "该回到书桌了",
      reason: null,
    });
    expect(instance.snapshot(T0 + 11 * MIN).stats.reminderCount).toBe(1);
    // 同一离桌片段不重复提醒。
    expect(instance.tick(T0 + 15 * MIN).emitted).toBe(false);
    expect(instance.snapshot(T0 + 15 * MIN).stats.reminderCount).toBe(1);
  });

  it("语音提醒需默认关闭后显式开启、授权扬声器且设备支持；否则只推送", () => {
    const { instance } = companion({
      voiceEnabled: true,
      speakerAuthorized: false,
      deviceSpeakerSupported: true,
    });
    expect(instance.manualReminder(T0).delivery).toBe("push_only");
    instance.updateConfig({ speakerAuthorized: true, deviceSpeakerSupported: false }, T0);
    expect(instance.manualReminder(T0 + 1000).delivery).toBe("push_only");
    instance.updateConfig({ deviceSpeakerSupported: true }, T0 + 2000);
    const voice = instance.manualReminder(T0 + 3000, "休息一下眼睛");
    expect(voice).toMatchObject({ emitted: true, delivery: "voice", text: "休息一下眼睛" });
    expect(instance.snapshot(T0 + 3000).stats.voiceReminderCount).toBe(1);
  });

  it("每天最多 3 次提醒（含远程一键提醒），跨日后重置", () => {
    const { instance } = companion();
    expect(instance.manualReminder(T0).emitted).toBe(true);
    expect(instance.manualReminder(T0 + 1000).emitted).toBe(true);
    expect(instance.manualReminder(T0 + 2000, "该回到书桌了").emitted).toBe(true);
    const blocked = instance.manualReminder(T0 + 3000);
    expect(blocked.emitted).toBe(false);
    expect(blocked.reason).toBe("daily_limit");
    expect(instance.snapshot(T0 + 3000).stats.reminderCount).toBe(3);

    const nextDay = new Date(2026, 11, 19, 16, 0, 0).getTime();
    const fresh = instance.manualReminder(nextDay);
    expect(fresh.emitted).toBe(true);
    expect(instance.snapshot(nextDay).stats.date).toBe("2026-12-19");
    expect(instance.snapshot(nextDay).stats.reminderCount).toBe(1);
  });

  it("暂停后不再提醒（包括离桌与远程），恢复后继续；支持设备暂停状态同步", () => {
    const { instance } = companion();
    instance.pause(T0);
    expect(instance.getConfig().paused).toBe(true);
    instance.ingest(obs({ labels: ["child_left_desk"] }), T0 + 1 * MIN);
    const pausedTick = instance.tick(T0 + 20 * MIN);
    expect(pausedTick.emitted).toBe(false);
    expect(instance.manualReminder(T0 + 21 * MIN)).toMatchObject({ emitted: false, reason: "paused" });
    instance.resume(T0 + 22 * MIN);
    const afterResume = instance.manualReminder(T0 + 22 * MIN);
    expect(afterResume.emitted).toBe(true);
    // 设备上报暂停同样生效。
    expect(instance.syncPause(true, "device", T0 + 23 * MIN).paused).toBe(true);
    expect(instance.manualReminder(T0 + 24 * MIN).reason).toBe("paused");
  });

  it("不确定观察被忽略；不读取作业内容、不产生音频字段", () => {
    const { instance } = companion();
    expect(classifyHomeworkPresence(obs({ uncertain: true, labels: ["child_left_desk"] }))).toBe(
      "unknown",
    );
    const result = instance.ingest(
      obs({ uncertain: true, labels: ["child_left_desk"], summary: "孩子离开了" }),
      T0,
    );
    expect(result.presence).toBe("unknown");
    expect(result.stats.awayCount).toBe(0);
    expect(result.stats.lastPresence).toBe("unknown");
    expect(result.reminder).toBeNull();
    // 只按结构化标签/摘要关键词判断状态，观察里没有任何音频字段。
    expect(classifyHomeworkPresence(obs({ labels: ["child_left_desk"] }))).toBe("away");
    expect(classifyHomeworkPresence(obs({ labels: ["unknown_label"], summary: "正常在座" }))).toBe("seated");
    expect(JSON.stringify(result)).not.toContain("audio");
  });

  it("配置校验、模板识别与本地持久化", () => {
    const storage = memoryStorage();
    expect(isHomeworkScene({ sceneId: "s-homework", name: "作业陪伴", template: "homework" })).toBe(true);
    expect(isHomeworkScene({ sceneId: "s1", name: "作业陪伴" })).toBe(true);
    expect(isHomeworkScene({ sceneId: "s2", name: "门口提醒", template: "door" })).toBe(false);

    const normalized = normalizeHomeworkConfig({
      leaveThresholdMin: 999,
      dailyLimit: 9,
      reminders: ["  远眺一会儿  ", ""],
    });
    expect(normalized.leaveThresholdMin).toBe(60);
    expect(normalized.dailyLimit).toBe(3);
    expect(normalized.reminders).toEqual(["远眺一会儿", "该回到书桌了"]);

    const { instance } = companion({ leaveThresholdMin: 15, voiceEnabled: true }, storage);
    expect(JSON.parse(storage.data.get(HOMEWORK_CONFIG_KEY)!)).toMatchObject({
      leaveThresholdMin: 15,
      voiceEnabled: true,
    });
    expect(loadHomeworkConfig(storage)).toMatchObject({ leaveThresholdMin: 15, voiceEnabled: true });
    expect(instance.getConfig().paused).toBe(false);
  });
});