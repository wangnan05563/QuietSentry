import type { AiEvent, EvidenceFrame, SceneRule } from "./types";

export interface CropRect {
  /** 归一化坐标 0..1。 */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FramePlan {
  frames: EvidenceFrame[];
  crop: CropRect;
  targetLongEdge: number;
  jpegQuality: number;
  faceBlur: boolean;
}

const GRID_COLS = 4;
const GRID_ROWS = 3;
const DURING_TIMES = [0, 700];

function frameHash(eventId: string, index: number, atMs: number): string {
  let hash = 0x811c9dc5;
  const text = `${eventId}:${index}:${atMs}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** 由归一化网格求最小包围盒；无有效网格时返回整帧。 */
export function cropRectForZones(zoneGrid: number[] | undefined, cols = GRID_COLS, rows = GRID_ROWS): CropRect {
  const cells = (zoneGrid ?? []).filter((cell) => Number.isInteger(cell) && cell >= 0 && cell < cols * rows);
  if (!cells.length) return { x: 0, y: 0, w: 1, h: 1 };
  let minCol = cols;
  let maxCol = -1;
  let minRow = rows;
  let maxRow = -1;
  for (const cell of cells) {
    const row = Math.floor(cell / cols);
    const col = cell % cols;
    minCol = Math.min(minCol, col);
    maxCol = Math.max(maxCol, col);
    minRow = Math.min(minRow, row);
    maxRow = Math.max(maxRow, row);
  }
  return {
    x: round4(minCol / cols),
    y: round4(minRow / rows),
    w: round4((maxCol - minCol + 1) / cols),
    h: round4((maxRow - minRow + 1) / rows),
  };
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function scaleToLongEdge(width: number, height: number, longEdge = 768): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  if (longest <= longEdge) return { width: Math.round(width), height: Math.round(height) };
  const ratio = longEdge / longest;
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

/**
 * 帧选择：事件前 1 帧（-1500ms）、中 1–2 帧、后 1 帧（+1000ms），总 1–4 帧。
 * 仅产出计划与裁剪参数；像素处理交给 MediaService。
 */
export function planFrames(event: AiEvent, scene: SceneRule): FramePlan {
  const count = Math.min(4, Math.max(1, Math.floor(scene.gate.maxFrames)));
  const purposes: Array<EvidenceFrame["purpose"]> =
    count === 1
      ? ["during"]
      : count === 2
        ? ["pre", "during"]
        : count === 3
          ? ["pre", "during", "post"]
          : ["pre", "during", "during", "post"];

  let duringIndex = 0;
  const frames: EvidenceFrame[] = purposes.map((purpose, index) => {
    let atMs = 0;
    if (purpose === "pre") atMs = -1500;
    if (purpose === "during") {
      atMs = DURING_TIMES[Math.min(duringIndex, DURING_TIMES.length - 1)];
      duringIndex += 1;
    }
    if (purpose === "post") atMs = 1000;
    return { index, atMs, purpose, hash: frameHash(event.eventId, index, atMs) };
  });

  return {
    frames,
    crop: cropRectForZones(event.zoneGrid),
    targetLongEdge: 768,
    jpegQuality: 80,
    faceBlur: scene.privacy.modelPolicy !== "local_only" || scene.privacy.faceBlur,
  };
}
