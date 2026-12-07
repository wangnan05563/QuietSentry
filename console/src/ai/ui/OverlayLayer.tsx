import { useEffect, useState } from "react";
import type { Severity } from "../types";

export interface OverlayBox {
  id: string;
  /** 归一化坐标 0..1。 */
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  severity?: Severity;
}

export type OverlayStatus = "ok" | "warn" | "off";

export interface OverlayLayerProps {
  boxes: OverlayBox[];
  statusText: string;
  lastAnalyzedAt?: number;
  sceneName?: string;
  /** AI 总开关；关闭时不渲染任何框。 */
  active?: boolean;
  /** 状态点：正常/需注意/关闭。 */
  status?: OverlayStatus;
  /** 超过该时长无新分析即淡出，默认 10 秒。 */
  staleAfterMs?: number;
  /** 测试注入的当前时刻。 */
  now?: number;
}

function timeLabel(at?: number): string {
  if (!at) return "尚未分析";
  return new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
}

/** 实时 AI 叠层：只展示模型给出的框与状态，不遮挡原始画面操作。 */
export function OverlayLayer({
  boxes,
  statusText,
  lastAnalyzedAt,
  sceneName,
  active = true,
  status = "ok",
  staleAfterMs = 10_000,
  now,
}: OverlayLayerProps) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const stale =
    active &&
    lastAnalyzedAt !== undefined &&
    (now ?? tick) - lastAnalyzedAt > staleAfterMs;
  const dot = !active ? "off" : stale ? "warn" : status;
  const footerText = !active
    ? "AI 未开启，叠层不显示"
    : stale
      ? "超过 10 秒未更新，叠层已淡出"
      : statusText;

  return (
    <div
      className={`ai-overlay${active ? "" : " ai-overlay-inactive"}${stale ? " ai-overlay-stale" : ""}`}
      role="group"
      aria-label="AI 实时叠层"
    >
      <div className="ai-overlay-grid" aria-hidden="true" />
      {active &&
        boxes.map((box) => (
          <div
            key={box.id}
            className={`ai-box ai-box-${box.severity ?? "info"}`}
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.w * 100}%`,
              height: `${box.h * 100}%`,
            }}
          >
            <span className="ai-box-label">{box.label}</span>
          </div>
        ))}
      <div className="ai-overlay-footer">
        <span className={`ai-dot ai-dot-${dot}`} aria-hidden="true" />
        <span>{footerText}</span>
        {sceneName ? <span className="ai-overlay-scene">{sceneName}</span> : null}
        <span className="ai-overlay-time">最近分析 {timeLabel(lastAnalyzedAt)}</span>
        <span className="ai-overlay-note">仅 AI 标注，不代表身份判断</span>
      </div>
    </div>
  );
}
