import { CalendarDays, ChevronRight, FileCheck2, X } from "lucide-react";
import type { DailySummary, DailySummaryItem, DailySummaryPrefs } from "../dailySummary";

export interface DailySummaryCardProps {
  summary: DailySummary | null;
  prefs: DailySummaryPrefs;
  onGenerate: () => void;
  onPrefsChange: (prefs: DailySummaryPrefs) => void;
  onOpenItem: (item: DailySummaryItem) => void;
  onDismiss?: () => void;
  storageNote?: string;
}

export function DailySummaryCard({
  summary,
  prefs,
  onGenerate,
  onPrefsChange,
  onOpenItem,
  onDismiss,
}: DailySummaryCardProps) {
  return (
    <section className="panel ai-daily-summary" aria-label="AI 每日摘要">
      <div className="ai-daily-summary-head">
        <div className="ai-daily-summary-title">
          <CalendarDays size={16} aria-hidden="true" />
          <strong>AI 每日摘要</strong>
          <span className="badge">仅本地生成</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭每日摘要"
          title="本题关闭，之后可在下方重新生成"
          onClick={onDismiss}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="ai-daily-summary-controls">
        <label className="ai-daily-summary-toggle">
          <input
            type="checkbox"
            checked={prefs.enabled}
            onChange={(event) =>
              onPrefsChange({ ...prefs, enabled: event.target.checked })
            }
          />
          <span>启用每日摘要</span>
        </label>
        <label className="ai-daily-summary-time">
          <span>生成时间</span>
          <input
            type="time"
            aria-label="每日摘要生成时间"
            value={prefs.time}
            disabled={!prefs.enabled}
            onChange={(event) =>
              onPrefsChange({ ...prefs, time: event.target.value })
            }
          />
        </label>
        <button type="button" className="btn secondary" onClick={onGenerate}>
          生成今日摘要
        </button>
      </div>

      {summary ? (
        <div className="ai-daily-summary-body" data-testid="daily-summary-body">
          <p className="ai-daily-summary-text">{summary.text}</p>
          <div className="ai-daily-summary-stats">
            <span>事件数 {summary.eventCount}</span>
            <span>AI 确认 {summary.aiConfirmed}</span>
            <span>不确定 {summary.aiUncertain}</span>
            <span>误报 {summary.falsePositive}</span>
            <span>
              设备健康 在线 {summary.deviceHealth.online}/{summary.deviceHealth.total}
              {summary.deviceHealth.offline > 0
                ? ` · 离线 ${summary.deviceHealth.offline}`
                : ""}
              {summary.deviceHealth.attention > 0
                ? ` · 需关注 ${summary.deviceHealth.attention}`
                : ""}
            </span>
          </div>
          {summary.topItems.length > 0 ? (
            <div className="ai-daily-summary-items">
              <div className="ai-daily-summary-subtitle">最值得看的三条</div>
              {summary.topItems.map((item) => (
                <button
                  key={item.observationId}
                  type="button"
                  className="ai-daily-summary-item"
                  onClick={() => onOpenItem(item)}
                >
                  {item.evidence.thumbnailDataUrl ? (
                    <img
                      src={item.evidence.thumbnailDataUrl}
                      alt="证据缩略图"
                      className="ai-daily-summary-thumb"
                    />
                  ) : (
                    <FileCheck2 size={16} aria-hidden="true" />
                  )}
                  <span className="ai-daily-summary-item-text">
                    <span>{item.text}</span>
                    <small>证据：观察 {item.observationId} · 事件 {item.eventId}</small>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <p className="ai-daily-summary-empty">今日暂无 AI 重点观察，原始事件仍会在事件页保留。</p>
          )}
          <p className="ai-daily-summary-foot">
            生成于 {new Date(summary.generatedAt).toLocaleTimeString("zh-CN", { hour12: false })}，仅在本机统计，不上传云端。
          </p>
        </div>
      ) : (
        <p className="ai-daily-summary-empty">
          {prefs.enabled
            ? `将在每天 ${prefs.time} 自动生成；也可以现在手动生成。`
            : "每日自动摘要已关闭；仍可手动生成今日摘要。"}
        </p>
      )}
    </section>
  );
}