import type { KeyValueStorage } from "./persistence";
import { defaultAiStorage } from "./persistence";
import type { Observation, SceneRule } from "./types";

export const HOMEWORK_CONFIG_KEY = "quietsentry.ai.homework.v1";
export const HOMEWORK_STATS_KEY = "quietsentry.ai.homework.stats.v1";

export const DEFAULT_LEAVE_THRESHOLD_MIN = 10;
export const MIN_LEAVE_THRESHOLD_MIN = 1;
export const MAX_LEAVE_THRESHOLD_MIN = 60;
export const MAX_DAILY_HOMEWORK_REMINDERS = 3;
export const DEFAULT_HOMEWORK_REMINDERS = ["休息一下眼睛", "该回到书桌了"] as const;

export type HomeworkPresence = "seated" | "away" | "unknown";
export type HomeworkReminderKind = "away" | "break" | "manual";
export type HomeworkReminderDelivery = "voice" | "push_only";
export type HomeworkReminderBlockReason =
  | "disabled"
  | "paused"
  | "daily_limit"
  | "not_due"
  | "no_presence";

export interface HomeworkCompanionConfig {
  enabled: boolean;
  /** 离桌阈值（分钟），默认 10。 */
  leaveThresholdMin: number;
  /** 语音提醒默认关闭；需同时在 Console 授权设备扬声器且设备上报支持。 */
  voiceEnabled: boolean;
  /** 家长是否已授权设备扬声器；默认关闭。 */
  speakerAuthorized: boolean;
  /** 设备端是否上报支持语音播报；Console 不伪造设备能力。 */
  deviceSpeakerSupported: boolean;
  /** 每日提醒上限，默认且最大 3 次。 */
  dailyLimit: number;
  reminders: string[];
  /** 孩子/家长暂停；暂停后不再提醒（包括远程一键提醒）。 */
  paused: boolean;
}

export interface HomeworkDailyStats {
  date: string;
  seatedMs: number;
  awayCount: number;
  reminderCount: number;
  voiceReminderCount: number;
  lastPresence: HomeworkPresence;
  /** 当前连续在座/离桌片段的起点（用于累计时长）。 */
  presenceSince: number | null;
  awaySince: number | null;
  awayEpisodeReminded: boolean;
  lastReminderAt: number | null;
  lastReminderText: string | null;
}

export interface HomeworkReminderResult {
  emitted: boolean;
  delivery: HomeworkReminderDelivery | null;
  text: string | null;
  reason: HomeworkReminderBlockReason | null;
  at: number;
}

export interface HomeworkCompanionSnapshot {
  config: HomeworkCompanionConfig;
  stats: HomeworkDailyStats;
}

export interface HomeworkIngestResult extends HomeworkCompanionSnapshot {
  presence: HomeworkPresence;
  reminder: HomeworkReminderResult | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function homeworkDayKey(at: number): string {
  const d = new Date(at);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function clampLeaveThreshold(value: unknown): number {
  const num = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : DEFAULT_LEAVE_THRESHOLD_MIN;
  return Math.min(MAX_LEAVE_THRESHOLD_MIN, Math.max(MIN_LEAVE_THRESHOLD_MIN, num));
}

export function defaultHomeworkConfig(): HomeworkCompanionConfig {
  return {
    enabled: true,
    leaveThresholdMin: DEFAULT_LEAVE_THRESHOLD_MIN,
    voiceEnabled: false,
    speakerAuthorized: false,
    deviceSpeakerSupported: false,
    dailyLimit: MAX_DAILY_HOMEWORK_REMINDERS,
    reminders: [...DEFAULT_HOMEWORK_REMINDERS],
    paused: false,
  };
}

export function normalizeHomeworkConfig(value: unknown): HomeworkCompanionConfig {
  const defaults = defaultHomeworkConfig();
  if (!isRecord(value)) return defaults;
  const rawReminders = Array.isArray(value.reminders) ? value.reminders : [];
  const reminders = defaults.reminders.map((fallback, index) => {
    const candidate = rawReminders[index];
    return typeof candidate === "string" && candidate.trim()
      ? candidate.trim().slice(0, 60)
      : fallback;
  });
  const dailyLimit =
    typeof value.dailyLimit === "number" && Number.isFinite(value.dailyLimit)
      ? Math.min(MAX_DAILY_HOMEWORK_REMINDERS, Math.max(0, Math.round(value.dailyLimit)))
      : MAX_DAILY_HOMEWORK_REMINDERS;
  return {
    enabled: value.enabled !== false,
    leaveThresholdMin: clampLeaveThreshold(value.leaveThresholdMin),
    voiceEnabled: value.voiceEnabled === true,
    speakerAuthorized: value.speakerAuthorized === true,
    deviceSpeakerSupported: value.deviceSpeakerSupported === true,
    dailyLimit,
    reminders,
    paused: value.paused === true,
  };
}

export function defaultHomeworkStats(now: number): HomeworkDailyStats {
  return {
    date: homeworkDayKey(now),
    seatedMs: 0,
    awayCount: 0,
    reminderCount: 0,
    voiceReminderCount: 0,
    lastPresence: "unknown",
    presenceSince: null,
    awaySince: null,
    awayEpisodeReminded: false,
    lastReminderAt: null,
    lastReminderText: null,
  };
}

export function normalizeHomeworkStats(value: unknown, now: number): HomeworkDailyStats {
  const base = defaultHomeworkStats(now);
  if (!isRecord(value) || value.date !== base.date) return base;
  const nonNeg = (input: unknown) =>
    typeof input === "number" && Number.isFinite(input) && input >= 0 ? input : 0;
  const presence =
    value.lastPresence === "seated" || value.lastPresence === "away" || value.lastPresence === "unknown"
      ? value.lastPresence
      : "unknown";
  return {
    date: base.date,
    seatedMs: nonNeg(value.seatedMs),
    awayCount: Math.round(nonNeg(value.awayCount)),
    reminderCount: Math.min(
      MAX_DAILY_HOMEWORK_REMINDERS,
      Math.round(nonNeg(value.reminderCount)),
    ),
    voiceReminderCount: Math.min(
      MAX_DAILY_HOMEWORK_REMINDERS,
      Math.round(nonNeg(value.voiceReminderCount)),
    ),
    lastPresence: presence,
    presenceSince:
      typeof value.presenceSince === "number" && Number.isFinite(value.presenceSince)
        ? value.presenceSince
        : null,
    awaySince:
      typeof value.awaySince === "number" && Number.isFinite(value.awaySince)
        ? value.awaySince
        : null,
    awayEpisodeReminded: value.awayEpisodeReminded === true,
    lastReminderAt:
      typeof value.lastReminderAt === "number" && Number.isFinite(value.lastReminderAt)
        ? value.lastReminderAt
        : null,
    lastReminderText: typeof value.lastReminderText === "string" ? value.lastReminderText : null,
  };
}

function storageOf(storage?: KeyValueStorage): KeyValueStorage | undefined {
  return storage ?? defaultAiStorage();
}

export function loadHomeworkConfig(storage?: KeyValueStorage): HomeworkCompanionConfig {
  try {
    const raw = storageOf(storage)?.getItem(HOMEWORK_CONFIG_KEY);
    return raw ? normalizeHomeworkConfig(JSON.parse(raw)) : defaultHomeworkConfig();
  } catch {
    return defaultHomeworkConfig();
  }
}

export function saveHomeworkConfig(config: HomeworkCompanionConfig, storage?: KeyValueStorage): void {
  try {
    storageOf(storage)?.setItem(HOMEWORK_CONFIG_KEY, JSON.stringify(normalizeHomeworkConfig(config)));
  } catch {
    // 存储不可用不阻断主流程。
  }
}

export function loadHomeworkStats(now: number, storage?: KeyValueStorage): HomeworkDailyStats {
  try {
    const raw = storageOf(storage)?.getItem(HOMEWORK_STATS_KEY);
    return raw ? normalizeHomeworkStats(JSON.parse(raw), now) : defaultHomeworkStats(now);
  } catch {
    return defaultHomeworkStats(now);
  }
}

export function saveHomeworkStats(stats: HomeworkDailyStats, storage?: KeyValueStorage): void {
  try {
    storageOf(storage)?.setItem(HOMEWORK_STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }
}

/** 判断场景是否属于作业陪伴（模板/名称/编号），仅用于筛选观察，不识别作业内容。 */
export function isHomeworkScene(scene?: Pick<SceneRule, "sceneId" | "name" | "template"> | null): boolean {
  if (!scene) return false;
  if (scene.template === "homework") return true;
  if (/homework/i.test(scene.sceneId)) return true;
  return /作业|书桌/.test(scene.name);
}

/**
 * 仅根据结构化标签/不确定状态判断在座或离桌；不读取、不分析作业内容，也不涉及音频。
 * 不确定结果一律忽略，避免误报触发提醒。
 */
export function classifyHomeworkPresence(observation: Observation): HomeworkPresence {
  if (observation.uncertain) return "unknown";
  const labels = (observation.labels ?? []).map((label) => String(label).toLowerCase());
  const joined = labels.join(" ");
  if (
    /child_left_desk|left_desk|leave_desk|left_seat|away|absent|离桌|离开/.test(joined) ||
    /离桌|离开书桌|不在书桌/.test(observation.summary ?? "")
  ) {
    return "away";
  }
  if (/child_seated|seated|at_desk|present|study|在座|在书桌/.test(joined)) return "seated";
  // 作业陪伴场景只做在座/离桌判断：模型确认的非离桌人形事件视为在座。
  return "seated";
}

/**
 * 合并设备上报的暂停状态与 Console 状态：任意一端暂停即暂停（孩子关闭场景/暂停需被尊重并同步）。
 */
export function reconcileHomeworkPause(
  config: HomeworkCompanionConfig,
  devicePaused: boolean | null | undefined,
): HomeworkCompanionConfig {
  if (typeof devicePaused !== "boolean") return config;
  return { ...config, paused: config.paused || devicePaused };
}

export interface HomeworkCompanionOptions {
  config?: Partial<HomeworkCompanionConfig>;
  stats?: HomeworkDailyStats;
  storage?: KeyValueStorage;
  now?: () => number;
}

/**
 * 作业陪伴统计与提醒控制器（T09075）：
 * - 只统计在座时长/离桌次数/提醒次数；离桌达到阈值（默认 10 分钟）触发一次提醒；
 * - 语音提醒默认关闭，需扬声器授权且设备支持，否则只推送（push_only）；
 * - 每天最多 3 次；暂停后不再提醒；不做作业内容识别、不判对错、不录音。
 */
export class HomeworkCompanion {
  private cfg: HomeworkCompanionConfig;
  private stats: HomeworkDailyStats;
  private readonly storage?: KeyValueStorage;
  private readonly now: () => number;
  private readonly listeners = new Set<(snapshot: HomeworkCompanionSnapshot) => void>();

  constructor(options: HomeworkCompanionOptions = {}) {
    this.storage = options.storage ?? defaultAiStorage();
    this.now = options.now ?? Date.now;
    const current = this.now();
    const storedConfig = loadHomeworkConfig(this.storage);
    this.cfg = normalizeHomeworkConfig({ ...storedConfig, ...(options.config ?? {}) });
    this.stats = options.stats
      ? normalizeHomeworkStats(options.stats, current)
      : loadHomeworkStats(current, this.storage);
    this.ensureDay(current);
    this.persist();
  }

  subscribe(listener: (snapshot: HomeworkCompanionSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const listener of this.listeners) listener(snap);
  }

  private persist(): void {
    saveHomeworkConfig(this.cfg, this.storage);
    saveHomeworkStats(this.stats, this.storage);
  }

  private ensureDay(now: number): void {
    const day = homeworkDayKey(now);
    if (this.stats.date === day) return;
    // 旧时间戳（如异步回调/固定时钟 emit）不允许把已进入新一天的统计回滚。
    if (this.stats.date > day) return;
    const wasPaused = this.cfg.paused;
    this.stats = { ...defaultHomeworkStats(now), lastPresence: "unknown" };
    // 跨日保留暂停状态（由用户显式恢复），避免午夜自动恢复提醒。
    this.cfg = { ...this.cfg, paused: wasPaused };
  }

  /** 把当前在座片段累计到 seatedMs，并把片段起点推进到 now（避免重复累计/时钟回拨倒扣）。 */
  private accrueSeated(now: number): void {
    this.ensureDay(now);
    if (this.stats.lastPresence === "seated" && this.stats.presenceSince !== null) {
      if (now <= this.stats.presenceSince) return;
      this.stats.seatedMs += now - this.stats.presenceSince;
      this.stats.presenceSince = now;
    }
  }

  snapshot(now: number = this.now()): HomeworkCompanionSnapshot {
    this.accrueSeated(now);
    return {
      config: { ...this.cfg, reminders: [...this.cfg.reminders] },
      stats: { ...this.stats },
    };
  }

  getConfig(): HomeworkCompanionConfig {
    return { ...this.cfg, reminders: [...this.cfg.reminders] };
  }

  updateConfig(patch: Partial<HomeworkCompanionConfig>, now: number = this.now()): HomeworkCompanionConfig {
    this.accrueSeated(now);
    this.cfg = normalizeHomeworkConfig({ ...this.cfg, ...patch });
    this.persist();
    this.emit();
    return this.getConfig();
  }

  /** 与设备同步暂停状态：consolePaused=true 由家长/Console 发起；devicePaused 来自设备上报。 */
  syncPause(paused: boolean, source: "console" | "device", now: number = this.now()): HomeworkCompanionConfig {
    const merged =
      source === "device"
        ? reconcileHomeworkPause(this.cfg, paused)
        : { ...this.cfg, paused };
    return this.updateConfig(merged, now);
  }

  pause(now: number = this.now()): HomeworkCompanionConfig {
    return this.syncPause(true, "console", now);
  }

  resume(now: number = this.now()): HomeworkCompanionConfig {
    return this.updateConfig({ paused: false }, now);
  }

  private canRemind(now: number): HomeworkReminderBlockReason | null {
    this.ensureDay(now);
    this.accrueSeated(now);
    if (!this.cfg.enabled) return "disabled";
    if (this.cfg.paused) return "paused";
    if (this.stats.reminderCount >= this.cfg.dailyLimit) return "daily_limit";
    return null;
  }

  /** 真正发出一条提醒（语音或仅推送），累计次数并记录最近提醒。 */
  private dispatchReminder(
    kind: HomeworkReminderKind,
    now: number,
    textOverride?: string,
  ): HomeworkReminderResult {
    const blocked = this.canRemind(now);
    if (blocked) {
      return { emitted: false, delivery: null, text: null, reason: blocked, at: now };
    }
    const fallback = kind === "away" ? this.cfg.reminders[1] : this.cfg.reminders[0];
    const text = (textOverride ?? fallback ?? "").trim().slice(0, 60) || DEFAULT_HOMEWORK_REMINDERS[0];
    const canVoice =
      this.cfg.voiceEnabled && this.cfg.speakerAuthorized && this.cfg.deviceSpeakerSupported;
    const delivery: HomeworkReminderDelivery = canVoice ? "voice" : "push_only";
    this.stats.reminderCount += 1;
    if (canVoice) this.stats.voiceReminderCount += 1;
    this.stats.lastReminderAt = now;
    this.stats.lastReminderText = text;
    this.persist();
    this.emit();
    return { emitted: true, delivery, text, reason: null, at: now };
  }

  /** 家长远程一键提醒（默认休息一下眼睛，可自定义提醒语）；同样受暂停与每日 3 次限制。 */
  manualReminder(now: number = this.now(), text?: string): HomeworkReminderResult {
    return this.dispatchReminder("manual", now, text ?? this.cfg.reminders[0]);
  }

  /** 休息提醒（使用第一条自定义提醒语）。 */
  breakReminder(now: number = this.now()): HomeworkReminderResult {
    return this.dispatchReminder("break", now);
  }

  /**
   * 摄入一条作业场景观察：更新在座/离桌统计；离桌时立即检查是否已超过阈值并触发提醒。
   * 不确定观察不会改变在座状态，也不会触发提醒。
   */
  ingest(observation: Observation, at: number = this.now()): HomeworkIngestResult {
    this.ensureDay(at);
    this.accrueSeated(at);
    const presence = classifyHomeworkPresence(observation);
    if (presence !== "unknown") {
      if (presence !== this.stats.lastPresence) {
        if (presence === "away") {
          this.stats.awayCount += 1;
          this.stats.awaySince = at;
          this.stats.awayEpisodeReminded = false;
        } else {
          this.stats.awaySince = null;
          this.stats.awayEpisodeReminded = false;
          this.stats.presenceSince = at;
        }
        this.stats.lastPresence = presence;
        this.persist();
      } else if (presence === "seated" && this.stats.presenceSince === null) {
        this.stats.presenceSince = at;
      }
    }
    const reminder = this.checkAwayThreshold(at);
    this.emit();
    return { ...this.snapshot(at), presence, reminder };
  }

  private checkAwayThreshold(now: number): HomeworkReminderResult | null {
    if (this.stats.lastPresence !== "away" || this.stats.awaySince === null) return null;
    if (this.stats.awayEpisodeReminded) return null;
    const thresholdMs = this.cfg.leaveThresholdMin * 60_000;
    if (now - this.stats.awaySince < thresholdMs) return null;
    const result = this.dispatchReminder("away", now);
    if (result.emitted) {
      this.stats.awayEpisodeReminded = true;
      this.persist();
    }
    // 未发出（暂停/关闭/达到每日上限）时不消耗本轮离桌提醒机会；恢复/次日由 tick 继续判断。
    return result;
  }

  /** 定时检查（不依赖新观察）：到达离桌阈值后发出提醒，不晚于阈值 + 60 秒。 */
  tick(now: number = this.now()): HomeworkReminderResult {
    this.ensureDay(now);
    this.accrueSeated(now);
    const reminder = this.checkAwayThreshold(now);
    if (reminder) return reminder;
    const blocked = this.cfg.paused ? "paused" : !this.cfg.enabled ? "disabled" : "not_due";
    return { emitted: false, delivery: null, text: null, reason: blocked, at: now };
  }
}