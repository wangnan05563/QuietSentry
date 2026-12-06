import type { AiPhase } from "../types";

export interface AiStatusPanelProps {
  phase: AiPhase;
  statusText: string;
  modelLabel?: string;
  queued?: number;
  onEnable: () => void;
  onDisable: () => void;
  onPause: () => void;
  onResume: () => void;
  onRetry: () => void;
}

const tone: Record<AiPhase, string> = {
  off: "muted",
  connecting: "warn",
  ready: "ok",
  analyzing: "ok",
  degraded: "danger",
  paused: "warn",
};

const phaseLabel: Record<AiPhase, string> = {
  off: "已关闭",
  connecting: "连接中",
  ready: "值守中",
  analyzing: "分析中",
  degraded: "已降级",
  paused: "隐私暂停",
};

/** AI 开关与状态卡片（PRD §5.2 状态文案）。 */
export function AiStatusPanel(props: AiStatusPanelProps) {
  const { phase } = props;
  const active = phase === "ready" || phase === "analyzing";
  const showEnable = phase === "off";
  const showResume = phase === "paused";
  const showRetry = phase === "degraded";

  return (
    <section className={`ai-status ai-tone-${tone[phase]}`} aria-live="polite">
      <div className="ai-status-main">
        <span className={`ai-dot ai-dot-${tone[phase]}`} aria-hidden="true" />
        <div>
          <div className="ai-status-label">
            AI 值守
            <span className="ai-badge">{phaseLabel[phase]}</span>
          </div>
          <p className="ai-status-text">{props.statusText}</p>
          <p className="ai-status-meta">
            {props.modelLabel ? `模型：${props.modelLabel}` : "尚未配置模型"}
            {typeof props.queued === "number" && props.queued > 0 ? ` · 排队 ${props.queued}` : ""}
          </p>
        </div>
      </div>
      <div className="ai-actions">
        {showEnable && (
          <button type="button" className="ai-btn ai-btn-primary" onClick={props.onEnable}>
            开启 AI 值守
          </button>
        )}
        {showRetry && (
          <button type="button" className="ai-btn ai-btn-primary" onClick={props.onRetry}>
            立即重试
          </button>
        )}
        {showResume && (
          <button type="button" className="ai-btn ai-btn-primary" onClick={props.onResume}>
            恢复 AI
          </button>
        )}
        {active && (
          <button type="button" className="ai-btn" onClick={props.onPause}>
            隐私暂停
          </button>
        )}
        {phase !== "off" && (
          <button type="button" className="ai-btn ai-btn-ghost" onClick={props.onDisable}>
            关闭
          </button>
        )}
      </div>
    </section>
  );
}
