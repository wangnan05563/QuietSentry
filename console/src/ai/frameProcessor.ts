import type { FramePlan, CropRect } from "./frameSelector";
import { scaleToLongEdge } from "./frameSelector";
import type { AiEvent } from "./types";

/** 像素级裁剪矩形（整数，已夹紧到图像边界内）。 */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ProcessedFrame {
  dataUrl: string;
  width: number;
  height: number;
  crop: CropRect;
  blurredBoxes: NormalizedBox[];
}

interface Canvas2DLike {
  filter: string;
  drawImage(image: unknown, ...args: number[]): void;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray; width: number; height: number };
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
}

interface CanvasLike {
  width: number;
  height: number;
  getContext(type: "2d"): Canvas2DLike | null;
  toDataURL(type?: string, quality?: number): string;
}

export interface FrameProcessDeps {
  loadImage(src: string): Promise<{ width: number; height: number; element: unknown }>;
  createCanvas(width: number, height: number): CanvasLike;
}

/** 归一化裁剪矩形 → 像素矩形；越界与过小值夹紧，保证至少 1×1。 */
export function cropRectToPixels(rect: CropRect, width: number, height: number): PixelRect {
  const x = Math.max(0, Math.min(width - 1, Math.round(rect.x * width)));
  const y = Math.max(0, Math.min(height - 1, Math.round(rect.y * height)));
  const w = Math.max(1, Math.min(width - x, Math.round(rect.w * width)));
  const h = Math.max(1, Math.min(height - y, Math.round(rect.h * height)));
  return { x, y, w, h };
}

function isSkinTone(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 60 || min > 240) return false;
  // 常见 RGB 肤色规则（含偏暗/偏亮人脸的宽区间，只用于粗粒度隐私模糊定位）。
  return r > 95 && g > 40 && b > 20 && max - min > 15 && Math.abs(r - g) > 10 && r > g && r > b;
}

/**
 * 粗粒度人脸候选框：在降采样网格上按肤色像素占比标记单元格并取连通域，
 * 返回原图坐标系下的归一化框。仅用于隐私模糊，不作为身份识别。
 */
export function detectFaceBoxes(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  cols = 12,
  rows = 9,
): NormalizedBox[] {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return [];
  const cellSkin = new Array<boolean>(cols * rows).fill(false);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / cols));
      const y0 = Math.floor((row * height) / rows);
      const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / rows));
      let skin = 0;
      let total = 0;
      for (let y = y0; y < y1 && y < height; y += 2) {
        for (let x = x0; x < x1 && x < width; x += 2) {
          const offset = (y * width + x) * 4;
          total += 1;
          if (isSkinTone(pixels[offset], pixels[offset + 1], pixels[offset + 2])) skin += 1;
        }
      }
      cellSkin[row * cols + col] = total > 0 && skin / total >= 0.35;
    }
  }
  const visited = new Array<boolean>(cols * rows).fill(false);
  const boxes: NormalizedBox[] = [];
  for (let start = 0; start < cellSkin.length; start += 1) {
    if (!cellSkin[start] || visited[start]) continue;
    const stack = [start];
    visited[start] = true;
    let minCol = cols;
    let maxCol = -1;
    let minRow = rows;
    let maxRow = -1;
    let cells = 0;
    while (stack.length) {
      const cell = stack.pop()!;
      const row = Math.floor(cell / cols);
      const col = cell % cols;
      cells += 1;
      minCol = Math.min(minCol, col);
      maxCol = Math.max(maxCol, col);
      minRow = Math.min(minRow, row);
      maxRow = Math.max(maxRow, row);
      const neighbours = [
        [row - 1, col],
        [row + 1, col],
        [row, col - 1],
        [row, col + 1],
      ];
      for (const [nr, nc] of neighbours) {
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const index = nr * cols + nc;
        if (cellSkin[index] && !visited[index]) {
          visited[index] = true;
          stack.push(index);
        }
      }
    }
    // 单个格子太小，可能只是木色/灯光噪点；只模糊成块出现的肤色区域。
    if (cells < 2) continue;
    const padX = 1 / cols;
    const padY = 1 / rows;
    boxes.push({
      x: Math.max(0, round4(minCol / cols - padX / 2)),
      y: Math.max(0, round4(minRow / rows - padY / 2)),
      w: round4(Math.min(1, (maxCol - minCol + 1) / cols + padX / 2)),
      h: round4(Math.min(1, (maxRow - minRow + 1) / rows + padY / 2)),
    });
  }
  return boxes;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function browserDeps(): FrameProcessDeps | null {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  return {
    loadImage: (src) =>
      new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight, element: image });
        image.onerror = () => reject(new Error("frame_decode_failed"));
        image.src = src;
      }),
    createCanvas: (width, height) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas as unknown as CanvasLike;
    },
  };
}

/**
 * 按 FramePlan 实际处理一帧：裁剪 → 长边缩放到 targetLongEdge → 人脸候选区域模糊 → JPEG 编码。
 * 任何一步失败都抛出（调用方不得回退上传原图）。
 */
export async function processFrame(
  source: string,
  plan: FramePlan,
  deps: FrameProcessDeps | null = browserDeps(),
): Promise<ProcessedFrame> {
  if (!deps) throw new Error("frame_processor_unavailable");
  const image = await deps.loadImage(source);
  if (!image.width || !image.height) throw new Error("frame_decode_failed");
  const crop = cropRectToPixels(plan.crop, image.width, image.height);
  const target = scaleToLongEdge(crop.w, crop.h, plan.targetLongEdge);
  if (!target.width || !target.height) throw new Error("frame_resize_failed");
  const canvas = deps.createCanvas(target.width, target.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("frame_canvas_unavailable");
  ctx.drawImage(image.element, crop.x, crop.y, crop.w, crop.h, 0, 0, target.width, target.height);

  const blurredBoxes: NormalizedBox[] = [];
  if (plan.faceBlur) {
    const pixels = ctx.getImageData(0, 0, target.width, target.height);
    const boxes = detectFaceBoxes(pixels.data, target.width, target.height);
    for (const box of boxes) {
      const bx = Math.max(0, Math.floor(box.x * target.width));
      const by = Math.max(0, Math.floor(box.y * target.height));
      const bw = Math.max(1, Math.min(target.width - bx, Math.ceil(box.w * target.width)));
      const bh = Math.max(1, Math.min(target.height - by, Math.ceil(box.h * target.height)));
      // 先拷到临时画布再以 blur 滤镜绘回原位置；半径随区域短边缩放（至少 6px）。
      const scratch = deps.createCanvas(bw, bh);
      const scratchCtx = scratch.getContext("2d");
      if (!scratchCtx) continue;
      scratchCtx.drawImage(canvas, bx, by, bw, bh, 0, 0, bw, bh);
      const radius = Math.max(6, Math.round(Math.min(bw, bh) * 0.18));
      ctx.filter = `blur(${radius}px)`;
      ctx.drawImage(scratch, 0, 0, bw, bh, bx, by, bw, bh);
      ctx.filter = "none";
      blurredBoxes.push(box);
    }
  }
  const dataUrl = canvas.toDataURL("image/jpeg", Math.min(1, Math.max(0.1, plan.jpegQuality / 100)));
  if (!/^data:image\/jpeg;base64,/.test(dataUrl)) throw new Error("frame_encode_failed");
  return { dataUrl, width: target.width, height: target.height, crop: plan.crop, blurredBoxes };
}

/** 一帧快照按 FramePlan 处理后，供计划中的全部证据帧位置复用；失败返回空数组（不上传原图）。 */
export async function processFramesForPlan(
  snapshotDataUrl: string | undefined,
  plan: FramePlan,
  deps: FrameProcessDeps | null = browserDeps(),
): Promise<string[]> {
  if (!snapshotDataUrl || !plan.frames.length) return [];
  try {
    const processed = await processFrame(snapshotDataUrl, plan, deps);
    return plan.frames.map(() => processed.dataUrl);
  } catch {
    return [];
  }
}

export async function processFramesForEvent(
  event: AiEvent,
  plan: FramePlan,
  deps: FrameProcessDeps | null = browserDeps(),
): Promise<string[]> {
  return processFramesForPlan(event.snapshotDataUrl, plan, deps);
}