import { useState } from "react";
import type { FeedbackType } from "../types";
import type { FeedbackReason } from "../feedback";

export interface FeedbackBarProps {
  observationId: string;
  sceneId: string;
  onSubmit: (type: FeedbackType, reason?: FeedbackReason) => void;
}

const REASONS: Array<{ value: FeedbackReason; label: string }> = [
  { value: "shadow", label: "影子/窗帘" },
  { value: "pet", label: "宠物" },
  { value: "screen", label: "电视/屏幕" },
  { value: "light", label: "光线变化" },
  { value: "other", label: "其他" },
];

/** 误报/漏报反馈条：一次点击记录，原因可选；调参建议需回到场景编辑确认。 */
export function FeedbackBar({ observationId, sceneId, onSubmit }: FeedbackBarProps) {
  const [askReason, setAskReason] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const submit = (type: FeedbackType, reason?: FeedbackReason) => {
    onSubmit(type, reason);
    setDone(type === "correct" ? "已记录：判断准确" : type === "false_positive" ? "已记录误报，可在场景里调参" : "已记录漏报");
    setAskReason(false);
  };

  if (done) {
    return (
      <div className="ai-feedback ai-feedback-done" role="status">
        <span>{done}</span>
        <button
          type="button"
          className="ai-link"
          onClick={() => {
            setDone(null);
            setAskReason(false);
          }}
        >
          再评一次
        </button>
      </div>
    );
  }

  return (
    <div className="ai-feedback" data-observation={observationId} data-scene={sceneId}>
      <span className="ai-feedback-title">这条判断准吗？</span>
      <button type="button" className="ai-chip" onClick={() => submit("correct")}>
        准确
      </button>
      <button type="button" className="ai-chip ai-chip-warn" onClick={() => setAskReason(true)}>
        误报
      </button>
      <button type="button" className="ai-chip" onClick={() => submit("missed")}>
        漏报
      </button>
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
  );
}
