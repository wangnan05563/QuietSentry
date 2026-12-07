import { ConversationOrchestrator } from "./conversation";
import type { Observation } from "./types";

export interface WorkspaceEvent {
  id: number;
  type: string;
  title: string;
  deviceId: number;
  occurredAt: string;
  occurredAtMs?: number;
  confidence: number;
}

export interface WorkspaceScene {
  sceneId: string;
  name: string;
  enabled: boolean;
}

export interface WorkspaceDevice {
  id: number | string;
  name: string;
  state?: string;
}

export interface WorkspaceDataOptions {
  events: WorkspaceEvent[];
  scenes: WorkspaceScene[];
  devices: WorkspaceDevice[];
  onlineCount: number;
  canReadFrames: () => boolean;
  /** AI 值守流水线产出的真实观察；缺省时如实回答“没有判断记录”。 */
  observations?: Observation[];
  now?: () => number;
}

function eventTime(event: WorkspaceEvent, now = Date.now()): number {
  return event.occurredAtMs ?? eventTimestamp(event, now);
}

/**
 * 事件时间归一：真机事件带毫秒时间戳；演示事件只有「今天/昨天 HH:mm:ss」展示文案。
 * 不把展示文案直接丢给 Date.parse（会得到 NaN），否则自然日查询会把事件全部排除。
 */
export function eventTimestamp(
  event: { occurredAtMs?: number; occurredAt: string },
  now = Date.now(),
): number {
  if (Number.isFinite(event.occurredAtMs)) return event.occurredAtMs as number;
  const parsed = Date.parse(event.occurredAt);
  if (Number.isFinite(parsed)) return parsed;
  const match = /^(今天|昨天)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(event.occurredAt.trim());
  if (!match) return now;
  const at = new Date(now);
  at.setHours(Number(match[2]), Number(match[3]), Number(match[4] ?? 0), 0);
  if (match[1] === "昨天") at.setDate(at.getDate() - 1);
  return at.getTime();
}

function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 把「今天/昨天/最近 N 天」换算成本地自然日区间，避免跨天口径漂移。 */
export function eventWindow(daysAgo: number, now = Date.now()): { from: number; to: number; label: string } {
  const today = startOfDay(now);
  if (daysAgo <= 0) return { from: today, to: now, label: "今天" };
  if (daysAgo === 1) return { from: today - 86_400_000, to: today, label: "昨天" };
  return { from: today - daysAgo * 86_400_000, to: now, label: `最近 ${daysAgo} 天` };
}

/**
 * 对话数据适配层：把 Console 的真实事件、场景、设备状态与 AI 观察接到 ConversationOrchestrator，
 * 只读查询；写操作仍由 UI 的确认卡接管。没有 VLM 观察时不伪造 AI 结论。
 */
export function createWorkspaceOrchestrator(options: WorkspaceDataOptions): ConversationOrchestrator {
  const now = options.now ?? Date.now;
  const observations = options.observations ?? [];
  const latestObservation = (): Observation | undefined =>
    [...observations].sort((a, b) => b.createdAt - a.createdAt)[0];
  const sceneName = (sceneId: string): string =>
    options.scenes.find((scene) => scene.sceneId === sceneId)?.name ?? sceneId;

  return new ConversationOrchestrator({
    async execute(name, args) {
      if (name === "query_events") {
        const days = Number(args.daysAgo ?? 0);
        const at = now();
        const window = eventWindow(Number.isFinite(days) ? days : 0, at);
        const list = options.events
          .filter((event) => {
            const stamp = eventTime(event, at);
            return stamp >= window.from && stamp < window.to;
          })
          .sort((a, b) => eventTime(b, at) - eventTime(a, at));
        if (!list.length) return { summary: `${window.label}没有事件记录。`, refs: [] };
        return {
          summary: `${window.label}有 ${list.length} 条事件：${list
            .slice(0, 3)
            .map((event) => `${event.title}（${event.occurredAt}）`)
            .join("；")}`,
          refs: list.slice(0, 5).map((event) => `event:${event.id}`),
        };
      }
      if (name === "get_event_detail") {
        const query = String(args.query ?? "");
        const at = now();
        const sorted = [...options.events].sort((a, b) => eventTime(b, at) - eventTime(a, at));
        const hit =
          sorted.find((event) => query.includes(String(event.id)) || query.includes(event.title)) ?? sorted[0];
        if (!hit) return { summary: "还没有可分析的事件。", refs: [] };
        return {
          summary: `最近一条是「${hit.title}」，发生在 ${hit.occurredAt}，事件置信度 ${(hit.confidence * 100).toFixed(0)}%。设备端只给事件，不代表身份判断。`,
          refs: [`event:${hit.id}`],
        };
      }
      if (name === "get_scene") {
        if (!options.scenes.length) return { summary: "还没有配置场景。可以在左侧用模板快速创建。", refs: [] };
        return {
          summary: `当前有 ${options.scenes.length} 个场景：${options.scenes
            .map((scene) => `${scene.name}${scene.enabled ? "（已启用）" : "（草稿）"}`)
            .join("、")}。`,
          refs: options.scenes.map((scene) => `scene:${scene.sceneId}`),
        };
      }
      if (name === "get_device_status") {
        return {
          summary: `共 ${options.devices.length} 台设备，${options.onlineCount} 台在线；AI 值守${
            options.canReadFrames() ? "正在读取画面" : "未开启，不读取画面"
          }。`,
          refs: [],
        };
      }
      if (name === "get_live_snapshot") {
        if (!options.canReadFrames()) {
          return { summary: "AI 值守未开启，我不会读取实时画面；监控与录像不受影响。", refs: ["snapshot:live"] };
        }
        const latest = latestObservation();
        if (latest) {
          return {
            summary: `AI 值守已开启。最近一次判断（${sceneName(latest.sceneId)}）：${latest.summary}，置信度 ${(latest.confidence * 100).toFixed(0)}%${latest.uncertain ? "，不确定，不告警" : ""}。`,
            refs: [`event:${latest.eventId}`, "snapshot:live"],
          };
        }
        return { summary: "AI 值守已开启，正在按场景门控抽取证据帧；当前没有可展示的判断。", refs: ["snapshot:live"] };
      }
      if (name === "get_latest_observation") {
        const latest = latestObservation();
        if (!latest) {
          return { summary: "当前还没有 VLM 判断记录；需要开启 AI 值守并接入本地模型。", refs: [] };
        }
        const at = new Date(latest.createdAt).toLocaleString("zh-CN", { hour12: false });
        return {
          summary: `最近一次判断（${sceneName(latest.sceneId)}，${at}）：${latest.summary}。置信度 ${(latest.confidence * 100).toFixed(0)}%，级别 ${latest.severity}${latest.uncertain ? "，不确定，不告警" : ""}。模型 ${latest.modelId}。`,
          refs: [`event:${latest.eventId}`, `observation:${latest.id}`],
        };
      }
      if (name === "submit_feedback") {
        const latest = latestObservation();
        if (latest) {
          return {
            summary: `请在「最近判断」里对「${latest.summary}」点误报/漏报，我会按具体观察记录。`,
            refs: [`observation:${latest.id}`],
          };
        }
        return { summary: "当前没有可反馈的 AI 判断；先开启值守并等待一次分析。", refs: [] };
      }
      return { summary: "当前版本还没有接入这项数据。", refs: [] };
    },
  });
}
