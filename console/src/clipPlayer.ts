import { clampPrelude, type ClipPart } from "./clipStore";

export const CLIP_MAIN_SECONDS = 12;

export interface ClipPartPlan {
  part: ClipPart;
  durationSeconds: number;
}

/** 事件播放顺序固定为：前片（如有）→ 主片段；时长先按清单，元数据加载后再校正。 */
export function initialClipParts(
  prevSeconds: number,
  mainSeconds = CLIP_MAIN_SECONDS,
): ClipPartPlan[] {
  const parts: ClipPartPlan[] = [];
  const prelude = clampPrelude(prevSeconds);
  if (prelude > 0) parts.push({ part: "prev", durationSeconds: prelude });
  parts.push({
    part: "main",
    durationSeconds: Number.isFinite(mainSeconds) && mainSeconds > 0 ? mainSeconds : CLIP_MAIN_SECONDS,
  });
  return parts;
}

export function clipTotalSeconds(parts: ClipPartPlan[]): number {
  return parts.reduce((sum, part) => sum + Math.max(0, part.durationSeconds), 0);
}

export interface ClipSeekTarget {
  index: number;
  localSeconds: number;
}

/** 把「前片 + 主片段」的合并时间轴映射到当前片段内的秒数。 */
export function seekOnClipTimeline(parts: ClipPartPlan[], seconds: number): ClipSeekTarget {
  if (parts.length === 0) return { index: 0, localSeconds: 0 };
  const total = clipTotalSeconds(parts);
  const target = Math.min(Math.max(0, Number.isFinite(seconds) ? seconds : 0), total);
  let start = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const duration = Math.max(0, parts[index].durationSeconds);
    const end = start + duration;
    const isLast = index === parts.length - 1;
    if (target < end || isLast) {
      return {
        index,
        localSeconds: Math.min(Math.max(0, target - start), duration),
      };
    }
    start = end;
  }
  return { index: parts.length - 1, localSeconds: parts[parts.length - 1].durationSeconds };
}

export function combinedClipTime(
  parts: ClipPartPlan[],
  index: number,
  localSeconds: number,
): number {
  if (parts.length === 0) return 0;
  const safeIndex = Math.min(Math.max(0, index), parts.length - 1);
  const before = parts
    .slice(0, safeIndex)
    .reduce((sum, part) => sum + Math.max(0, part.durationSeconds), 0);
  const duration = Math.max(0, parts[safeIndex].durationSeconds);
  return before + Math.min(Math.max(0, localSeconds), duration);
}

export interface ClipPartWindow {
  durationSeconds: number;
  startOffset: number;
}

/**
 * 设备返回的是完整 30 秒分片：
 * - prev 只取尾部 N 秒，覆盖事件前片；
 * - main 从事件前 5 秒（或分片开头）起播，不把事件前的无关画面全部播完。
 */
export function clipPartWindow(
  part: ClipPart,
  mediaDuration: number,
  targetSeconds: number,
  mainStartSeconds = 0,
): ClipPartWindow {
  const media = Math.max(0, Number.isFinite(mediaDuration) ? mediaDuration : 0);
  if (part === "main") {
    const start = Math.min(Math.max(0, mainStartSeconds), media);
    return { durationSeconds: Math.max(0, media - start), startOffset: start };
  }
  const playable = Math.min(Math.max(0, targetSeconds), media);
  return { durationSeconds: playable, startOffset: Math.max(0, media - playable) };
}

/** 把 Rust/浏览器错误转成用户能判断下一步的提示；保留原始原因便于排障。 */
export function clipFailureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const message = raw.trim() || "未知错误";
  let hint = "";
  if (/HTTP\s*401|401/i.test(message)) hint = "配对令牌失效或权限不足，请重新配对设备。";
  else if (/HTTP\s*404|404/i.test(message)) hint = "设备端片段不存在或尚未完成收尾。";
  else if (/ftyp|MP4|mp4|解码|decode/i.test(message)) hint = "片段损坏或编码不受支持。";
  else if (/curl|连接|超时|timed out|network|network error/i.test(message)) {
    hint = "无法连接设备，请检查设备在线状态与网络。";
  }
  return hint ? `${hint}（${message}）` : message;
}
