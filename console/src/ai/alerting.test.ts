import { describe, expect, it, vi } from "vitest";
import { AlertPolicy } from "./alertPolicy";
import {
  buildAlertPayload,
  canReceiveAlert,
  confidenceBand,
  DEFAULT_AI_ALERT_PREFS,
  deliverAiAlert,
  loadAlertPreferences,
  parseAlertPreferences,
  saveAlertPreferences,
} from "./alerting";
import type { AiAlertPreferences } from "./alerting";
import { MemoryKeyValueStorage } from "./persistence";
import { buildSceneTemplate } from "./sceneTemplates";
import type { Observation, SceneRule } from "./types";

const NOW = new Date(2026, 11, 18, 10, 0, 0).getTime();

function scene(): SceneRule {
  return { ...buildSceneTemplate("door", { cameraId: "1", now: NOW }), enabled: true };
}

function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    id: "obs-9-v1",
    eventId: "9",
    sceneId: "door",
    sceneVersion: 1,
    modelId: "local-vlm",
    summary: "门口有一名成人在徘徊",
    labels: ["person"],
    confidence: 0.88,
    severity: "watch",
    state: "stored",
    uncertain: false,
    evidenceFrames: [{ index: 0, atMs: 0, purpose: "during", hash: "h0" }],
    latencyMs: 120,
    costCny: 0,
    createdAt: NOW,
    ...overrides,
  };
}

function prefs(overrides: Partial<AiAlertPreferences> = {}): AiAlertPreferences {
  return { ...DEFAULT_AI_ALERT_PREFS, ...overrides };
}

describe("T09067 AI 告警通道与角色分级", () => {
  it("告警偏好可持久化并容错非法免打扰时间", () => {
    const storage = new MemoryKeyValueStorage();
    saveAlertPreferences(prefs({ minSeverity: "urgent", soundEnabled: false, quietHours: { start: "22:00", end: "07:00" } }), storage);
    const loaded = loadAlertPreferences(storage);
    expect(loaded.minSeverity).toBe("urgent");
    expect(loaded.soundEnabled).toBe(false);
    expect(loaded.quietHours).toEqual({ start: "22:00", end: "07:00" });
    expect(parseAlertPreferences('{"quietHours":{"start":"99:99","end":"x"}}').quietHours).toBeUndefined();
    expect(parseAlertPreferences("not-json")).toEqual(DEFAULT_AI_ALERT_PREFS);
  });

  it("置信度带分段：高 ≥0.85，中 ≥0.65，低 <0.65，uncertain 单独标注", () => {
    expect(confidenceBand(0.9)).toBe("高");
    expect(confidenceBand(0.85)).toBe("高");
    expect(confidenceBand(0.65)).toBe("中");
    expect(confidenceBand(0.64)).toBe("低");
    expect(confidenceBand(0.95, true)).toBe("不确定");
  });

  it("Guest 永不接收；Member 自选最低级别；关闭开关不推送", () => {
    expect(canReceiveAlert("Guest", prefs(), observation()).allowed).toBe(false);
    expect(canReceiveAlert("Member", prefs({ minSeverity: "urgent" }), observation({ severity: "watch" })).allowed).toBe(false);
    expect(canReceiveAlert("Member", prefs({ minSeverity: "urgent" }), observation({ severity: "urgent" })).allowed).toBe(true);
    expect(canReceiveAlert("Owner", prefs({ enabled: false }), observation({ severity: "urgent" })).allowed).toBe(false);
    expect(canReceiveAlert("Owner", prefs(), observation({ uncertain: true })).allowed).toBe(false);
  });

  it("告警内容包含设备、场景、原因、置信度带、证据缩略图与查看/误报动作", () => {
    const payload = buildAlertPayload(observation(), scene(), {
      deviceName: "客厅摄像头",
      thumbnailDataUrl: "data:image/jpeg;base64,THUMB",
    });
    expect(payload.title).toContain("关注");
    expect(payload.body).toContain("设备：客厅摄像头");
    expect(payload.body).toContain("场景：");
    expect(payload.body).toContain("原因：门口有一名成人在徘徊");
    expect(payload.body).toContain("置信度：高（88%）");
    expect(payload.thumbnailDataUrl).toContain("THUMB");
    expect(payload.actions.map((item) => item.id)).toEqual(["view", "false_positive"]);
    expect(payload.playSound).toBe(false);
    expect(buildAlertPayload(observation({ severity: "urgent" }), scene()).playSound).toBe(true);
  });

  it("urgent 提示音可设置关闭；系统通知失败仍回退应用内告警条", async () => {
    const notify = vi.fn(async () => ({ shown: true, reason: "windows_toast" }));
    const onSound = vi.fn();
    const urgent = observation({ severity: "urgent" });
    const withSound = await deliverAiAlert(urgent, scene(), { deviceName: "门口" }, {
      role: "Owner",
      prefs: prefs({ soundEnabled: true }),
      systemNotificationEnabled: true,
      notify,
      onSound,
    });
    expect(withSound.delivered).toBe(true);
    expect(withSound.systemShown).toBe(true);
    expect(withSound.soundPlayed).toBe(true);
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(withSound.payload!.title, withSound.payload!.body);

    const silent = await deliverAiAlert(urgent, scene(), {}, {
      role: "Owner",
      prefs: prefs({ soundEnabled: false }),
      systemNotificationEnabled: true,
      notify: vi.fn(async () => ({ shown: false, reason: "browser_preview" })),
      onSound,
    });
    expect(silent.delivered).toBe(true);
    expect(silent.systemShown).toBe(false);
    expect(silent.soundPlayed).toBe(false);
    expect(silent.reason).toContain("browser_preview");
    expect(onSound).toHaveBeenCalledTimes(1);

    const guest = await deliverAiAlert(urgent, scene(), {}, {
      role: "Guest",
      prefs: prefs(),
      systemNotificationEnabled: true,
      notify,
      onSound,
    });
    expect(guest.delivered).toBe(false);
    expect(guest.reason).toContain("Guest");
  });

  it("免打扰时段接入告警策略：watch 只记录，urgent 仍通知", () => {
    const at = new Date(2026, 11, 18, 23, 30, 0).getTime();
    const policy = new AlertPolicy({ now: () => at, quietHours: { start: "22:00", end: "07:00" } });
    const sceneRule = scene();
    expect(policy.decide(observation({ id: "obs-a", severity: "watch" }), sceneRule).notify).toBe(false);
    const urgent = policy.decide(observation({ id: "obs-b", severity: "urgent", labels: ["person"] }), sceneRule);
    expect(urgent.notify).toBe(true);
  });
});