import { useEffect, useState } from "react";
import { Power, PowerOff } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import type { AiStateMachine } from "../stateMachine";
import type { AiPhase } from "../types";
import {
  hasCompletedAiOnboarding,
  markAiOnboardingDone,
  onboardingCopy,
  type PrivacySummary,
  type SimpleStorage,
} from "../privacyStatus";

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

const DEFAULT_PRIVACY: PrivacySummary = {
  key: "local",
  label: "本地 · 画面不出局域网",
  detail: "当前仅启用本地模型：画面只在本机/局域网内交给模型，不会上传云端。",
};

export interface AiQuickStatusProps {
  machine: AiStateMachine;
  lastAnalyzedAt?: number;
  compact?: boolean;
  onToggle?: (enabled: boolean) => void;
  /** 当前模型策略推导出的隐私状态；缺省按本地展示。 */
  privacy?: PrivacySummary;
  /** 首次开启引导的存储（测试可注入）。 */
  onboardingStorage?: SimpleStorage | null;
}

/** 监控页 / 设置页共用：总开关、状态胶囊、模型隐私与最近分析时间。 */
export function AiQuickStatus({
  machine,
  lastAnalyzedAt,
  compact = false,
  onToggle,
  privacy = DEFAULT_PRIVACY,
  onboardingStorage,
}: AiQuickStatusProps) {
  const [state, setState] = useState(machine.state);
  const [onboarding, setOnboarding] = useState(false);

  useEffect(() => machine.subscribe(setState), [machine]);

  const canEnable = state.phase === "off" || state.phase === "degraded";
  const lastLabel = lastAnalyzedAt
    ? new Date(lastAnalyzedAt).toLocaleTimeString("zh-CN", { hour12: false })
    : "尚未分析";
  const copy = onboardingCopy(privacy);

  const enableNow = () => {
    const changed = machine.enable();
    if (changed) onToggle?.(true);
  };

  const toggle = () => {
    if (canEnable) {
      // 首次开启先展示 1 屏说明，确认后才真正启用。
      if (!hasCompletedAiOnboarding(onboardingStorage)) {
        setOnboarding(true);
        return;
      }
      enableNow();
      return;
    }
    const changed = machine.disable();
    if (changed) onToggle?.(false);
  };

  const confirmOnboarding = () => {
    markAiOnboardingDone(onboardingStorage);
    setOnboarding(false);
    enableNow();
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
            <span className="ai-quick-privacy" data-privacy-mode={privacy.key}>{privacy.label}</span>
          </div>
          <p className="ai-status-text">{machine.statusText(undefined, privacy.label)}</p>
          <p className="ai-status-meta">最近分析 {lastLabel}</p>
        </div>
      </div>
      <IconButton
        icon={canEnable ? Power : PowerOff}
        label={canEnable ? "开启 AI 值守" : "停止 AI 值守"}
        description={
          canEnable
            ? `启用 AI 值守（${privacy.label}）`
            : "停止 AI 值守，结束本地画面分析"
        }
        tone={canEnable ? "primary" : "ghost"}
        className="ai-quick-toggle"
        onClick={toggle}
      />
      {onboarding && (
        <div
          className="ai-onboarding-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOnboarding(false);
          }}
        >
          <div
            className="ai-onboarding"
            role="dialog"
            aria-modal="true"
            aria-labelledby="aiOnboardingTitle"
            aria-describedby="aiOnboardingDesc"
          >
            <h2 id="aiOnboardingTitle">{copy.title}</h2>
            <ul id="aiOnboardingDesc">
              <li>{copy.readScope}</li>
              <li>{copy.privacy}</li>
              <li>{copy.closeImpact}</li>
            </ul>
            <div className="ai-onboarding-actions">
              <button type="button" className="ai-btn" onClick={() => setOnboarding(false)}>
                取消
              </button>
              <button type="button" className="ai-btn ai-btn-primary" onClick={confirmOnboarding}>
                确认并开启
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}