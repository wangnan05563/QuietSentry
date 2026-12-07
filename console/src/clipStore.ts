export type ClipPart = "prev" | "main";

export interface ClipEndpoint {
  part: ClipPart;
  path: string;
  durationSeconds: number;
  role: string;
}

export interface ClipManifest {
  eventId: number;
  endpoints: ClipEndpoint[];
  mainSeconds: number;
  preludeSeconds: number;
  preludeShortfall: number;
  totalSeconds: number;
  preludeComplete: boolean;
}

const PRELUDE_TARGET_SECONDS = 5;

/** 设备片段接口：/api/clip?id=...&part=main|prev。只构造地址，不伪造媒体。 */
export function clipPath(eventId: number, part: ClipPart): string {
  if (!Number.isInteger(eventId) || eventId <= 0) throw new Error("事件 ID 无效");
  return `/api/clip?id=${eventId}&part=${part}`;
}

export function clampPrelude(prevSeconds: number): number {
  if (!Number.isFinite(prevSeconds) || prevSeconds <= 0) return 0;
  return Math.min(PRELUDE_TARGET_SECONDS, Math.round(prevSeconds * 10) / 10);
}

/** 事件片段清单：主片段 + 上一分片尾部；首分片不足 5 秒时如实返回缺口。 */
export function buildClipManifest(eventId: number, prevSeconds: number, mainSeconds = 12): ClipManifest {
  if (!Number.isInteger(eventId) || eventId <= 0) throw new Error("事件 ID 无效");
  if (!Number.isFinite(mainSeconds) || mainSeconds <= 0) throw new Error("主片段时长无效");
  const preludeSeconds = clampPrelude(prevSeconds);
  const endpoints: ClipEndpoint[] = [];
  if (preludeSeconds > 0) {
    endpoints.push({
      part: "prev",
      path: clipPath(eventId, "prev"),
      durationSeconds: preludeSeconds,
      role: "事件前片",
    });
  }
  endpoints.push({
    part: "main",
    path: clipPath(eventId, "main"),
    durationSeconds: mainSeconds,
    role: "事件主片段",
  });
  return {
    eventId,
    mainSeconds,
    preludeSeconds,
    preludeShortfall: Math.round((PRELUDE_TARGET_SECONDS - preludeSeconds) * 10) / 10,
    totalSeconds: Math.round((preludeSeconds + mainSeconds) * 10) / 10,
    preludeComplete: preludeSeconds >= PRELUDE_TARGET_SECONDS,
    endpoints,
  };
}

/** T06719：首分片不足 5 秒时的拼接计划；只取前片尾部，缺口不补帧。 */
export interface PreludeSegment {
  part: ClipPart;
  role: string;
  durationSeconds: number;
}

export interface PreludePlan {
  targetSeconds: number;
  availableSeconds: number;
  shortfallSeconds: number;
  sourceTailSeconds: number;
  segments: PreludeSegment[];
}

export function buildPreludePlan(prevSeconds: number): PreludePlan {
  const availableSeconds = clampPrelude(prevSeconds);
  const segments: PreludeSegment[] = [];
  if (availableSeconds > 0) {
    segments.push({ part: "prev", role: "前片尾部", durationSeconds: availableSeconds });
  }
  segments.push({ part: "main", role: "主片段", durationSeconds: 12 });
  return {
    targetSeconds: PRELUDE_TARGET_SECONDS,
    availableSeconds,
    shortfallSeconds: Math.round((PRELUDE_TARGET_SECONDS - availableSeconds) * 10) / 10,
    sourceTailSeconds: availableSeconds,
    segments,
  };
}

/** T06719：前 5 秒拼接顺序固定为 前片尾部 → 主片段，缺口不补。 */
export function concatOrder(manifest: ClipManifest): ClipEndpoint[] {
  return [...manifest.endpoints].sort((a, b) => (a.part === "prev" ? -1 : b.part === "prev" ? 1 : 0));
}
