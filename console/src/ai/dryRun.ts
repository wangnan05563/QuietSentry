import type { AiEvent, SceneRule } from "./types";
import { matchScene } from "./eventCollector";

export interface DryRunInput {
  scene: SceneRule;
  events: AiEvent[];
  now?: number;
  windowMs?: number;
}

export interface DryRunResult {
  sceneId: string;
  /** 试运行使用的场景版本；与正式保存版本一致时用于确认回放的就是同一份规则。 */
  sceneVersion: number;
  totalEvents: number;
  matched: number;
  estimatedAlerts: number;
  labels: Record<string, number>;
  notes: string[];
}

/**
 * 试运行：回放最近 24 小时事件，估算触发次数与告警量（PRD §8.2）。
 * 不调用模型、不写观察；用于保存前给用户看影响面。
 */
export function dryRunScene(input: DryRunInput): DryRunResult {
  const now = input.now ?? Date.now();
  const windowMs = input.windowMs ?? 24 * 3600 * 1000;
  const from = now - windowMs;
  const events = input.events.filter((event) => event.occurredAt >= from && event.occurredAt <= now);
  const matchedEvents = events.filter((event) => matchScene(event, input.scene, event.occurredAt));

  const labels: Record<string, number> = {};
  let alerts = 0;
  let lastAlertAt = 0;
  for (const event of matchedEvents.slice().sort((a, b) => a.occurredAt - b.occurredAt)) {
    if (event.occurredAt - lastAlertAt < input.scene.decision.cooldownSec * 1000) continue;
    alerts += 1;
    lastAlertAt = event.occurredAt;
    const label = event.label ?? "unlabeled";
    labels[label] = (labels[label] ?? 0) + 1;
  }

  const notes: string[] = [];
  if (!events.length) notes.push("最近 24 小时没有事件，建议延长观察或先确认摄像头在线");
  else if (!matchedEvents.length) notes.push("有事件但没有命中该场景：检查时间计划、区域与事件类型");
  if (alerts > 20) notes.push("预计告警较多，建议提高置信度门槛或延长冷却时间");
  const shadowHits = matchedEvents.filter((event) => /影子|窗帘|电视|屏幕/.test(event.label ?? "")).length;
  if (shadowHits) notes.push("疑似影子/屏幕误报，建议补充反例并缩小区域");

  return { sceneId: input.scene.sceneId, sceneVersion: input.scene.version, totalEvents: events.length, matched: matchedEvents.length, estimatedAlerts: alerts, labels, notes };
}
