import { describe, expect, it, vi } from "vitest";
import type { FramePlan } from "./frameSelector";
import { cropRectToPixels, detectFaceBoxes, processFrame, processFramesForPlan } from "./frameProcessor";
import type { FrameProcessDeps } from "./frameProcessor";
import { AiPipeline } from "./pipeline";
import { AlertPolicy } from "./alertPolicy";
import { AiAuditLog } from "./auditLog";
import { EventCollector } from "./eventCollector";
import { ObservationStore } from "./observationStore";
import { buildSceneTemplate } from "./sceneTemplates";
import type { AiEvent, SceneRule } from "./types";
import type { ReviewEngineLike } from "./pipeline";

const NOW = new Date(2026, 11, 18, 10, 0, 0).getTime();

function scene(overrides: Partial<SceneRule> = {}): SceneRule {
  const base = buildSceneTemplate("door", { cameraId: "1", now: NOW });
  return {
    ...base,
    enabled: true,
    gate: { ...base.gate, minConfidence: 0.2, maxFrames: 2, zoneGrid: [5] },
    ...overrides,
  };
}

function event(snapshot = "data:image/jpeg;base64,ORIGINAL"): AiEvent {
  return {
    eventId: "7",
    deviceId: "1",
    type: "human",
    occurredAt: NOW,
    confidence: 0.9,
    snapshotDataUrl: snapshot,
  };
}

function makePlan(overrides: Partial<FramePlan> = {}): FramePlan {
  return {
    frames: [
      { index: 0, atMs: -1500, purpose: "pre", hash: "h0" },
      { index: 1, atMs: 0, purpose: "during", hash: "h1" },
    ],
    crop: { x: 0.25, y: 0.3333, w: 0.25, h: 0.3333 },
    targetLongEdge: 768,
    jpegQuality: 80,
    faceBlur: true,
    ...overrides,
  };
}

function fakeDeps(options: { width: number; height: number; skin?: boolean }): {
  deps: FrameProcessDeps;
  calls: Array<Record<string, unknown>>;
  filters: string[];
  finalSize: () => { width: number; height: number };
  encoded: Array<{ type?: string; quality?: number }>;
} {
  const calls: Array<Record<string, unknown>> = [];
  const filters: string[] = [];
  const encoded: Array<{ type?: string; quality?: number }> = [];
  let final = { width: 0, height: 0 };
  const deps: FrameProcessDeps = {
    loadImage: async () => ({ width: options.width, height: options.height, element: { tag: "img" } }),
    createCanvas: (width, height) => {
      final = { width, height };
      let isFinal = false;
      const ctx = {
        _filter: "none",
        get filter() {
          return this._filter;
        },
        set filter(value: string) {
          this._filter = value;
          if (value !== "none") filters.push(value);
        },
        drawImage: (image: unknown, ...args: number[]) => {
          calls.push({ image, args });
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4);
          if (options.skin) {
            // 左上 2×2 网格内填肤色像素（R=200,G=120,B=90）。
            for (let y = 0; y < Math.min(h, 120); y += 1) {
              for (let x = 0; x < Math.min(w, 100); x += 1) {
                const offset = (y * w + x) * 4;
                data[offset] = 200;
                data[offset + 1] = 120;
                data[offset + 2] = 90;
                data[offset + 3] = 255;
              }
            }
          }
          return { data, width: w, height: h };
        },
        fillStyle: "",
        fillRect: () => {},
      };
      const canvas = {
        width,
        height,
        getContext: () => ctx,
        toDataURL: (type?: string, quality?: number) => {
          isFinal = true;
          encoded.push({ type, quality });
          return `data:image/jpeg;base64,PROCESSED-${encoded.length}${isFinal ? "" : ""}`;
        },
      };
      return canvas;
    },
  };
  return { deps, calls, filters, finalSize: () => final, encoded };
}

describe("T09066 帧裁剪 / 缩放 / 人脸模糊预处理", () => {
  it("裁剪矩形按归一化坐标换算为像素并夹紧边界", () => {
    expect(cropRectToPixels({ x: 0.25, y: 0.3333, w: 0.25, h: 0.3333 }, 1280, 720)).toEqual({
      x: 320,
      y: 240,
      w: 320,
      h: 240,
    });
    expect(cropRectToPixels({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 100, 100)).toEqual({
      x: 90,
      y: 90,
      w: 10,
      h: 10,
    });
  });

  it("肤色成块区域被识别为待模糊框，噪点与空白画面不误报", () => {
    const width = 120;
    const height = 90;
    const data = new Uint8ClampedArray(width * height * 4);
    // 画面中央 30×30 肤色块 → 覆盖多个网格单元。
    for (let y = 30; y < 60; y += 1) {
      for (let x = 45; x < 75; x += 1) {
        const offset = (y * width + x) * 4;
        data[offset] = 200;
        data[offset + 1] = 130;
        data[offset + 2] = 100;
        data[offset + 3] = 255;
      }
    }
    const boxes = detectFaceBoxes(data, width, height);
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    expect(boxes[0].x).toBeGreaterThan(0.2);
    expect(boxes[0].x + boxes[0].w).toBeLessThan(0.9);
    expect(detectFaceBoxes(new Uint8ClampedArray(width * height * 4), width, height)).toEqual([]);
  });

  it("按 FramePlan 裁剪到目标长边 768 并在人脸区域应用模糊滤镜，输出 JPEG 质量 0.8", async () => {
    const fake = fakeDeps({ width: 3200, height: 2400, skin: true });
    const plan = makePlan();
    const result = await processFrame("data:image/jpeg;base64,ORIGINAL", plan, fake.deps);
    // 裁剪：3200×2400 的 0.25×0.3333 → 800×800；缩放到长边 768。
    expect(fake.calls[0].args).toEqual([800, 800, 800, 800, 0, 0, 768, 768]);
    expect(result.width).toBe(768);
    expect(result.height).toBe(768);
    expect(fake.filters.some((value) => value.startsWith("blur("))).toBe(true);
    expect(result.blurredBoxes.length).toBeGreaterThanOrEqual(1);
    expect(fake.encoded[fake.encoded.length - 1]).toEqual({ type: "image/jpeg", quality: 0.8 });
    expect(result.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("faceBlur=false 时不做模糊；无处理器或处理失败时返回空数组（永不上传原图）", async () => {
    const fake = fakeDeps({ width: 800, height: 600, skin: true });
    const result = await processFrame("data:image/jpeg;base64,ORIGINAL", makePlan({ faceBlur: false }), fake.deps);
    expect(fake.filters).toEqual([]);
    expect(result.blurredBoxes).toEqual([]);

    expect(await processFramesForPlan("data:image/jpeg;base64,ORIGINAL", makePlan(), null)).toEqual([]);
    const broken: FrameProcessDeps = {
      loadImage: async () => {
        throw new Error("decode_failed");
      },
      createCanvas: fake.deps.createCanvas,
    };
    expect(await processFramesForPlan("data:image/jpeg;base64,ORIGINAL", makePlan(), broken)).toEqual([]);
  });

  it("流水线把处理后的帧交给引擎，审计只记录处理后帧数，不出现原图", async () => {
    const fake = fakeDeps({ width: 1600, height: 1200, skin: true });
    const received: string[][] = [];
    const engine: ReviewEngineLike = {
      review: vi.fn(async (input) => {
        received.push(input.imageUrls);
        return {
          modelId: "cloud-agnes",
          raw: { summary: "门口有人", labels: ["person"], confidence: 0.9, evidence_indices: [0] },
          text: "{}",
          latencyMs: 10,
          costCny: 0,
        };
      }),
    };
    const audit = new AiAuditLog(() => NOW);
    const pipeline = new AiPipeline({
      collector: new EventCollector(() => [scene()], { now: () => NOW }),
      engine,
      store: new ObservationStore(() => NOW),
      alerts: new AlertPolicy({ now: () => NOW }),
      audit,
      frameUrls: (item, plan) => processFramesForPlan(item.snapshotDataUrl, plan, fake.deps),
      now: () => NOW,
    });
    pipeline.submit(event());
    const outcomes = await pipeline.drainBatch(1);
    expect(outcomes[0].status).toBe("stored");
    expect(received).toHaveLength(1);
    expect(received[0]).toHaveLength(2);
    for (const url of received[0]) {
      expect(url).toContain("PROCESSED-");
      expect(url).not.toContain("ORIGINAL");
    }
    const exported = audit.exportJsonl();
    expect(exported).toContain("ai.frames.prepared");
    expect(exported).toContain("预处理帧 2 张");
    expect(exported).not.toContain("ORIGINAL");
  });
});