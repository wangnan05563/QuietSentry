import type { AiAlertPreferences, AlertRole } from "../alerting";

export interface AiAlertSettingsProps {
  prefs: AiAlertPreferences;
  role: AlertRole;
  onChange: (next: AiAlertPreferences) => void;
}

/** 设置页“AI 告警与免打扰”（T09067 / AI-FR-07）：Owner 与 Member 可配级别，Member 可自选；Guest 不接收。 */
export function AiAlertSettings({ prefs, role, onChange }: AiAlertSettingsProps) {
  const guest = role === "Guest";
  const quietEnabled = Boolean(prefs.quietHours);
  return (
    <section className="panel settings-card ai-alert-settings" aria-labelledby="aiAlertSettingsTitle">
      <h2 id="aiAlertSettingsTitle">AI 告警与免打扰</h2>
      <p>
        仅 watch / urgent 推送；uncertain 与 info 只记录。每个事件最多一条通知，免打扰时段只压制 watch，紧急仍会提醒。
      </p>
      {guest ? (
        <div className="notice warn" role="status">
          当前角色为 Guest：不接收任何 AI 告警（观察仍写入本地历史）。
        </div>
      ) : (
        <>
          <div className="setting-row">
            <div className="setting-copy">
              <strong>接收 AI 告警</strong>
              <span>{role === "Member" ? "Member 可自选级别与声音" : "Owner 接收全部 AI 告警"}</span>
            </div>
            <button
              className="switch"
              type="button"
              role="switch"
              aria-label="接收 AI 告警"
              aria-checked={prefs.enabled}
              onClick={() => onChange({ ...prefs, enabled: !prefs.enabled })}
            >
              <span className="switch-track" aria-hidden="true" />
            </button>
          </div>
          <label className="field">
            <span>最低推送级别（Member 可自选）</span>
            <select
              className="input"
              aria-label="最低推送级别"
              value={prefs.minSeverity}
              onChange={(event) =>
                onChange({ ...prefs, minSeverity: event.target.value === "urgent" ? "urgent" : "watch" })
              }
            >
              <option value="watch">关注及以上（默认）</option>
              <option value="urgent">仅紧急</option>
            </select>
          </label>
          <label className="ai-check">
            <input
              type="checkbox"
              checked={prefs.soundEnabled}
              onChange={(event) => onChange({ ...prefs, soundEnabled: event.target.checked })}
            />
            紧急（urgent）告警播放提示音（可关闭）
          </label>
          <label className="ai-check">
            <input
              type="checkbox"
              checked={quietEnabled}
              onChange={(event) =>
                onChange({
                  ...prefs,
                  quietHours: event.target.checked ? { start: "22:00", end: "07:00" } : undefined,
                })
              }
            />
            启用免打扰时段（只记录 watch，不推送）
          </label>
          {quietEnabled && prefs.quietHours && (
            <div className="ai-alert-quiet-times">
              <label className="field">
                <span>开始</span>
                <input
                  className="input"
                  type="time"
                  aria-label="免打扰开始时间"
                  value={prefs.quietHours.start}
                  onChange={(event) =>
                    onChange({ ...prefs, quietHours: { start: event.target.value, end: prefs.quietHours!.end } })
                  }
                />
              </label>
              <label className="field">
                <span>结束</span>
                <input
                  className="input"
                  type="time"
                  aria-label="免打扰结束时间"
                  value={prefs.quietHours.end}
                  onChange={(event) =>
                    onChange({ ...prefs, quietHours: { start: prefs.quietHours!.start, end: event.target.value } })
                  }
                />
              </label>
            </div>
          )}
        </>
      )}
      <p className="settings-meta">
        通知包含设备、场景、一句原因、置信度带与证据缩略图；应用内告警条提供“查看 / 误报”动作，系统通知受设置页 Windows 本地通知总开关控制。
      </p>
    </section>
  );
}