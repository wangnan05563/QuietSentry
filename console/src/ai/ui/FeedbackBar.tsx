import { useState } from "react";
import { EyeOff, RotateCcw, ThumbsUp, TriangleAlert, Undo2 } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import type { AiFeedback, FeedbackType } from "../types";
import type { FeedbackReason, FeedbackStats } from "../feedback";

export interface FeedbackBarProps {
  observationId: string;
  sceneId: string;
  stats?: FeedbackStats;
  existing?: AiFeedback;
  onSubmit: (type: FeedbackType, reason?: FeedbackReason) => void;
  onUndo?: () => void;
  /** AI 关闭/暂停后历史观察只读：仅展示已有反馈，不再提供提交与撤销操作。 */
  readOnly?: boolean;
}

const REASONS: Array<{ value: FeedbackReason; label: string }> = [
  { value: "shadow", label: "影子/窗帘" },
  { value: "pet", label: "宠物" },
  { value: "screen", label: "电视/屏幕" },
  { value: "light", label: "光线变化" },
  { value: "other", label: "其他" },
];

function doneLabel(type: FeedbackType): string {
  if (type === "correct") return "已记录：判断准确";
  if (type === "false_positive") return "已记录误报，可在场景里调参";
  return "已记录漏报";
}

/** 误报/漏报反馈条：一次点击记录，原因可选；调参建议需回到场景编辑确认。 */
export function FeedbackBar({ observationId, sceneId, stats, existing, onSubmit, onUndo, readOnly = false }: FeedbackBarProps) {
  const [askReason, setAskReason] = useState(false);
  const [done, setDone] = useState<string | null>(existing ? doneLabel(existing.type) : null);

  if (readOnly) {
    return (
      <div className="ai-feedback-wrap">
        <div className="ai-feedback ai-feedback-readonly" role="note">
          <span>
            {existing ? doneLabel(existing.type) : "AI 值守已关闭，历史观察只读保留"}
          </span>
          <span className="ai-feedback-readonly-hint">只读：重新开启 AI 值守后才能修改反馈</span>
        </div>
        {stats && stats.total > 0 && (
          <p className="ai-feedback-stats">
            本场景统计：准确率 {(stats.accuracy * 100).toFixed(0)}% · 误报 {stats.falsePositive} 次 · 漏报 {stats.missed} 次
          </p>
        )}
      </div>
    );
  }

  const submit = (type: FeedbackType, reason?: FeedbackReason) => {
    onSubmit(type, reason);
    setDone(doneLabel(type));
    setAskReason(false);
  };

  const statsLine = stats && stats.total > 0 ? (
    <p className="ai-feedback-stats">
      本场景统计：准确率 {(stats.accuracy * 100).toFixed(0)}% · 误报 {stats.falsePositive} 次 · 漏报 {stats.missed} 次
    </p>
  ) : null;

  if (done) {
    return (
      <div className="ai-feedback-wrap">
        <div className="ai-feedback ai-feedback-done" role="status">
          <span>{done}</span>
          {onUndo && (
            <IconButton
              icon={Undo2}
              label="撤销反馈"
              description="撤销本次反馈并恢复场景统计"
              size="xs"
              tone="ghost"
              onClick={() => {
                onUndo();
                setDone(null);
                setAskReason(false);
              }}
            />
          )}
          <IconButton
            icon={RotateCcw}
            label="再评一次"
            description="重新评价这条判断"
            size="xs"
            tone="ghost"
            onClick={() => {
              setDone(null);
              setAskReason(false);
            }}
          />
        </div>
        {statsLine}
      </div>
    );
  }

  return (
    <div className="ai-feedback-wrap">
      <div className="ai-feedback" data-observation={observationId} data-scene={sceneId}>
        <span className="ai-feedback-title">这条判断准吗？</span>
        <IconButton
          icon={ThumbsUp}
          label="准确"
          description="判断准确，记录为正确"
          size="sm"
          tone="default"
          className="ai-feedback-icon"
          onClick={() => submit("correct")}
        />
        <IconButton
          icon={TriangleAlert}
          label="误报"
          description="判断有误，记录误报并选择原因"
          size="sm"
          tone="default"
          className="ai-feedback-icon ai-feedback-icon-warn"
          onClick={() => setAskReason(true)}
        />
        <IconButton
          icon={EyeOff}
          label="漏报"
          description="实际发生但 AI 未识别"
          size="sm"
          tone="default"
          className="ai-feedback-icon"
          onClick={() => submit("missed")}
        />
        {askReason && (
          <div className="ai-feedback-reasons">
            <span>原因：</span>
            {REASONS.map((reason) => (
              <button
                key={reason.value}
                type="button"
                className="ai-chip"
                onClick={() => submit("false_positive", reason.value)}
              >
                {reason.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {statsLine}
    </div>
  );
}
