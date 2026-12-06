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

export interface OverlayLayerProps {
  boxes: OverlayBox[];
  statusText: string;
  lastAnalyzedAt?: number;
  sceneName?: string;
}

function timeLabel(at?: number): string {
  if (!at) return "尚未分析";
  return new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
}

/** 实时 AI 叠层：只展示模型给出的框与状态，不遮挡原始画面操作。 */
export function OverlayLayer({ boxes, statusText, lastAnalyzedAt, sceneName }: OverlayLayerProps) {
  return (
    <div className="ai-overlay" role="group" aria-label="AI 实时叠层">
      <div className="ai-overlay-grid" aria-hidden="true" />
      {boxes.map((box) => (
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
        <span className="ai-dot ai-dot-ok" aria-hidden="true" />
        <span>{statusText}</span>
        {sceneName ? <span className="ai-overlay-scene">{sceneName}</span> : null}
        <span className="ai-overlay-time">最近分析 {timeLabel(lastAnalyzedAt)}</span>
        <span className="ai-overlay-note">仅 AI 标注，不代表身份判断</span>
      </div>
    </div>
  );
}
