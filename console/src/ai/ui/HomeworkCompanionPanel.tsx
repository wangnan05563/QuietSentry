import { BellRing, Pause, Play, TimerReset } from "lucide-react";
import type {
  HomeworkCompanionConfig,
  HomeworkCompanionSnapshot,
  HomeworkPresence,
} from "../homeworkCompanion";

export interface HomeworkCompanionPanelProps {
  snapshot: HomeworkCompanionSnapshot;
  onConfigChange: (patch: Partial<HomeworkCompanionConfig>) => void;
  onPauseToggle: (paused: boolean) => void;
  onManualReminder: (text?: string) => void;
  onBreakReminder?: () => void;
}

function presenceLabel(presence: HomeworkPresence): string {
  if (presence === "seated") return "在座";
  if (presence === "away") return "离桌";
  return "待观察";
}

function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  return hours > 0 ? `${hours} 小时 ${minutes} 分钟` : `${minutes} 分钟`;
}

export function HomeworkCompanionPanel({
  snapshot,
  onConfigChange,
  onPauseToggle,
  onManualReminder,
  onBreakReminder,
}: HomeworkCompanionPanelProps) {
  const { config, stats } = snapshot;
  const speakerReady = config.speakerAuthorized && config.deviceSpeakerSupported;
  const voiceActive = config.voiceEnabled && speakerReady;
  return (
    <section className="panel settings-card ai-homework-companion" aria-labelledby="homeworkCompanionTitle">
      <h2 id="homeworkCompanionTitle">作业陪伴</h2>
      <p className="ai-muted">
        只判断在座 / 离桌并做温和提醒；不识别作业内容、不判对错、不录音，也不上传音频。
      </p>

      <div className="ai-homework-stats" aria-label="作业陪伴今日统计">
        <span>在座 {formatDuration(stats.seatedMs)}</span>
        <span>离桌 {stats.awayCount} 次</span>
        <span>
          提醒 {stats.reminderCount}/{config.dailyLimit} 次
        </span>
        <span>当前 {presenceLabel(stats.lastPresence)}</span>
      </div>

      {config.paused && (
        <div className="notice" role="status">
          作业陪伴已暂停：不再生成提醒；暂停状态保存在本机并可与设备侧同步。
        </div>
      )}
      {!config.enabled && (
        <div className="notice" role="status">
          作业陪伴场景已关闭，仅保留统计；开启后才恢复离桌阈值提醒。
        </div>
      )}

      <div className="ai-homework-controls">
        <label>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => onConfigChange({ enabled: event.target.checked })}
          />
          <span>启用作业陪伴</span>
        </label>
        <label>
          <span>离桌阈值（分钟）</span>
          <input
            type="number"
            min={1}
            max={60}
            value={config.leaveThresholdMin}
            onChange={(event) =>
              onConfigChange({ leaveThresholdMin: Number(event.target.value) })
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={config.voiceEnabled}
            onChange={(event) => onConfigChange({ voiceEnabled: event.target.checked })}
          />
          <span>语音提醒（默认关闭）</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={config.speakerAuthorized}
            onChange={(event) =>
              onConfigChange({ speakerAuthorized: event.target.checked })
            }
          />
          <span>已授权设备扬声器</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={config.deviceSpeakerSupported}
            onChange={(event) =>
              onConfigChange({ deviceSpeakerSupported: event.target.checked })
            }
          />
          <span>设备上报支持语音播报</span>
        </label>
      </div>

      <p className="settings-meta">
        {voiceActive
          ? "语音提醒已就绪：设备支持并已授权，每日最多 3 次。"
          : config.voiceEnabled
            ? "语音提醒已开启，但扬声器未授权或设备不支持，当前仅推送提醒。"
            : "语音提醒默认关闭，当前仅推送提醒。"}
      </p>

      <div className="ai-homework-reminders">
        {config.reminders.map((text, index) => (
          <label key={`homework-reminder-${index}`}>
            <span>{index === 0 ? "休息提醒语" : "回桌提醒语"}</span>
            <input
              type="text"
              maxLength={60}
              value={text}
              onChange={(event) => {
                const next = [...config.reminders];
                next[index] = event.target.value;
                onConfigChange({ reminders: next });
              }}
            />
          </label>
        ))}
      </div>

      <div className="ai-homework-actions">
        <button
          type="button"
          className="btn secondary"
          onClick={() => onPauseToggle(!config.paused)}
        >
          {config.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
          {config.paused ? "恢复陪伴" : "暂停陪伴"}
        </button>
        <button
          type="button"
          className="btn secondary"
          onClick={() => onBreakReminder ? onBreakReminder() : onManualReminder(config.reminders[0])}
        >
          <TimerReset size={14} aria-hidden="true" />
          休息提醒
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={() => onManualReminder(config.reminders[1])}
        >
          <BellRing size={14} aria-hidden="true" />
          远程提醒回桌
        </button>
      </div>
      <p className="settings-meta">
        提醒记录：今日 {stats.reminderCount} 次（语音 {stats.voiceReminderCount} 次）
        {stats.lastReminderText ? `；最近一次：${stats.lastReminderText}` : "；尚未提醒"}
      </p>
    </section>
  );
}