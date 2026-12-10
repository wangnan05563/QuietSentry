import { useEffect, useState } from "react";
import { Power, PowerOff } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import type { AiStateMachine } from "../stateMachine";
import type { AiPhase } from "../types";

const phaseLabel: Record<AiPhase, string> = {
  off: "已关闭",
  connecting: "连接中",
  ready: "值守中",
  analyzing: "分析中",
  degraded: "已降级",
  paused: "隐私暂停",
};

const tone: Record<AiPhase, string> = {
  off: "muted",
  connecting: "warn",
  ready: "ok",
  analyzing: "ok",
  degraded: "danger",
  paused: "warn",
};

export interface AiQuickStatusProps {
  machine: AiStateMachine;
  lastAnalyzedAt?: number;
  compact?: boolean;
  onToggle?: (enabled: boolean) => void;
}

/** 监控页 / 设置页共用：总开关、状态胶囊、模型隐私与最近分析时间。 */
export function AiQuickStatus({ machine, lastAnalyzedAt, compact = false, onToggle }: AiQuickStatusProps) {
  const [state, setState] = useState(machine.state);

  useEffect(() => machine.subscribe(setState), [machine]);

  const active = state.phase === "ready" || state.phase === "analyzing";
  const canEnable = state.phase === "off" || state.phase === "degraded";
  const lastLabel = lastAnalyzedAt
    ? new Date(lastAnalyzedAt).toLocaleTimeString("zh-CN", { hour12: false })
    : "尚未分析";

  const toggle = () => {
    if (canEnable) {
      const changed = machine.enable();
      if (changed) onToggle?.(true);
      return;
    }
    const changed = machine.disable();
    if (changed) onToggle?.(false);
  };

  return (
    <section
      className={`ai-quick ai-quick-${compact ? "compact" : "full"} ai-tone-${tone[state.phase]}`}
      aria-label="AI 值守状态"
      aria-live="polite"
    >
      <div className="ai-quick-main">
        <span className={`ai-dot ai-dot-${tone[state.phase]}`} aria-hidden="true" />
        <div>
          <div className="ai-quick-title">
            AI 值守
            <span className="ai-badge">{phaseLabel[state.phase]}</span>
            <span className="ai-quick-privacy">本地 · 画面不出局域网</span>
          </div>
          <p className="ai-status-text">{machine.statusText()}</p>
          <p className="ai-status-meta">最近分析 {lastLabel}</p>
        </div>
      </div>
      <IconButton
        icon={canEnable ? Power : PowerOff}
        label={canEnable ? "开启 AI 值守" : active ? "关闭 AI" : "关闭"}
        description={
          canEnable
            ? "启用本地 AI 值守，画面不出局域网"
            : "关闭 AI 值守，停止本地画面分析"
        }
        tone={canEnable ? "primary" : "ghost"}
        className="ai-quick-toggle"
        onClick={toggle}
      />
    </section>
  );
}
