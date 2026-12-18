import { useState } from "react";
import { Activity, BellRing, Eraser, FileDown, RefreshCw } from "lucide-react";
import type { AuditStoreInfo } from "../auditStore";
import type { AiModel } from "../ai/types";
import type { AiStateMachine } from "../ai/stateMachine";
import { AiKeySettings } from "../ai/ui/AiKeySettings";
import { AiAlertSettings } from "../ai/ui/AiAlertSettings";
import { HomeworkCompanionPanel } from "../ai/ui/HomeworkCompanionPanel";
import { AiLocalApiSettings } from "../ai/ui/AiLocalApiSettings";
import type { LocalReadonlyApi } from "../ai/localApi";
import type { HomeworkCompanionConfig, HomeworkCompanionSnapshot } from "../ai/homeworkCompanion";
import type { AiAlertPreferences } from "../ai/alerting";
import type { PrivacySummary } from "../ai/privacyStatus";
import type { AiAuditLog } from "../ai/auditLog";
import type { ModelHealthTracker } from "../ai/modelHealth";
import { AiModelSettings } from "../ai/ui/AiModelSettings";
import { AiQuickStatus } from "../ai/ui/AiQuickStatus";
import { evaluateCacheQuota } from "../cacheQuota";
import { downloadText } from "../downloadText";
import { Icon } from "../icons";
import { buildPerformanceReport } from "../performanceMetrics";
import type { Preferences } from "../types";
import { IconButton } from "../ui/IconButton";
import { ACTION_COPY } from "../ui/actions";

export function SettingsPage({
  prefs,
  auditCount,
  auditStore,
  onToggle,
  onTestNotification,
  onQuota,
  onClearCache,
  onExportAudit,
  onExportDiagnostics,
  aiMachine,
  onAiToggle,
  onAiModelsSaved,
  onTestCloud,
  cloudTestResult,
  cloudTesting,
  aiAlertPrefs,
  onAiAlertPrefsChange,
  aiPrivacy,
  aiAudit,
  aiModelHealth,
  homeworkSnapshot,
  onHomeworkConfigChange,
  onHomeworkPauseToggle,
  onHomeworkManualReminder,
  onHomeworkBreakReminder,
  localApi,
  onLocalApiEvent,
}: {
  prefs: Preferences;
  auditCount: number;
  auditStore: AuditStoreInfo | null;
  onToggle: (key: "startAtLogin" | "notifications") => void;
  onTestNotification: () => void;
  onQuota: (value: number) => void;
  onClearCache: () => void;
  onExportAudit: () => void;
  onExportDiagnostics: () => void;
  aiMachine: AiStateMachine;
  onAiToggle: (enabled: boolean) => void;
  onAiModelsSaved: (models: AiModel[]) => void;
  onTestCloud: (modelId: string) => void;
  cloudTestResult: string | null;
  cloudTesting: boolean;
  aiAlertPrefs: AiAlertPreferences;
  onAiAlertPrefsChange: (next: AiAlertPreferences) => void;
  aiPrivacy?: PrivacySummary;
  aiAudit?: AiAuditLog;
  aiModelHealth?: ModelHealthTracker;
  homeworkSnapshot?: HomeworkCompanionSnapshot;
  onHomeworkConfigChange?: (patch: Partial<HomeworkCompanionConfig>) => void;
  onHomeworkPauseToggle?: (paused: boolean) => void;
  onHomeworkManualReminder?: (text?: string) => void;
  onHomeworkBreakReminder?: () => void;
  localApi?: LocalReadonlyApi;
  onLocalApiEvent?: (action: string, detail: string) => void;
}) {
  const quotaStatus = evaluateCacheQuota(prefs.cacheUsedGb, prefs.cacheQuotaGb, prefs.protectedGb ?? 0);
  const [perf, setPerf] = useState(() => buildPerformanceReport());
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">Windows 工作台</span> 默认安全
          </div>
          <h1>设置</h1>
          <p>通知、缓存与安全边界均可检查；本页面不写入真实用户数据。</p>
        </div>
      </div>
      <div className="settings-ai">
        <AiQuickStatus machine={aiMachine} onToggle={onAiToggle} privacy={aiPrivacy} />
      </div>
      <div className="settings-grid">
        <section className="panel settings-card" aria-labelledby="generalSettingsTitle">
          <h2 id="generalSettingsTitle">通用与通知</h2>
          <p>关闭窗口默认最小化到托盘；通知仅在应用运行期间出现。</p>
          <SettingRow title="开机启动" description="登录 Windows 后恢复托盘与设备连接" checked={prefs.startAtLogin} onChange={() => onToggle("startAtLogin")} />
          <SettingRow title="Windows 本地通知" description="应用退出或电脑睡眠后不提供云端推送" checked={prefs.notifications} onChange={() => onToggle("notifications")} />
          <div className="setting-row">
            <div className="setting-copy">
              <strong>签名安装与升级</strong>
              <span>仅 HTTPS 分发，校验 SHA-256 与 Updater 签名；拒绝降级，安装前保存状态并提示应用退出</span>
            </div>
            <span className="badge warn">等待发布证书</span>
          </div>
          <div className="setting-row">
            <div className="setting-copy">
              <strong>事件中心回退</strong>
              <span>系统通知被拒绝时，应用内仍保留事件</span>
            </div>
            <span className="badge ok">始终可用</span>
            <IconButton
              icon={BellRing}
              label={ACTION_COPY.testNotification.label}
              description={ACTION_COPY.testNotification.description}
              size="sm"
              onClick={onTestNotification}
            />
          </div>
        </section>
        <section className="panel settings-card" aria-labelledby="storageSettingsTitle">
          <h2 id="storageSettingsTitle">存储与配额</h2>
          <p>默认 10 GB，可设置 1–50 GB；锁定事件与最近 24 小时优先。</p>
          <label className="field">
            <span>Console 缓存上限</span>
            <input className="input" type="range" min="1" max="50" step="1" value={prefs.cacheQuotaGb} onChange={(event) => onQuota(Number(event.target.value))} />
          </label>
          <div className="setting-row">
            <div className="setting-copy">
              <strong>当前占用</strong>
              <span>
                {prefs.cacheUsedGb.toFixed(1)} GB / {prefs.cacheQuotaGb} GB
              </span>
            </div>
            <div className="setting-inline-actions">
              <span className="settings-meta">可清理 {quotaStatus.clearableGb.toFixed(1)} GB</span>
              <strong className="quota-value">{quotaStatus.percent}%</strong>
              <IconButton
                icon={Eraser}
                label={ACTION_COPY.clearCache.label}
                description={ACTION_COPY.clearCache.description(quotaStatus.clearableGb.toFixed(1))}
                size="sm"
                tone="ghost"
                disabled={!quotaStatus.canClearOrdinary}
                onClick={onClearCache}
              />
            </div>
          </div>
          <div className={`quota-bar ${quotaStatus.full ? "full" : ""}`} aria-hidden="true">
            <span style={{ width: `${quotaStatus.percent}%` }} />
          </div>
          <div className={`notice ${quotaStatus.full ? "danger" : "warn"}`}>{quotaStatus.message}</div>
        </section>
        <section className="panel settings-card" aria-labelledby="securitySettingsTitle">
          <h2 id="securitySettingsTitle">安全</h2>
          <p>设备凭据由 Rust core 保管，渲染层不直接读取文件或令牌。</p>
          <ul className="security-list">
            {[
              "Windows Credential Manager / DPAPI 保护",
              "HTTPS 证书指纹 pin",
              "HTTP-only 不发送令牌",
              "Updater 强制签名校验",
            ].map((text) => (
              <li key={text}>
                <Icon name="check" />
                {text}
              </li>
            ))}
          </ul>
          <div className="notice">设备端已校验：远程暂停仅 Owner 可发起，Member/Guest 返回 403 owner_required；恢复仍需在 Android 本机确认。</div>
        </section>
        <AiModelSettings
          onSaved={onAiModelsSaved}
          onTestCloud={onTestCloud}
          testResult={cloudTestResult}
          testing={cloudTesting}
          auditLog={aiAudit}
          modelHealth={aiModelHealth}
        />
        <AiAlertSettings prefs={aiAlertPrefs} role={prefs.role} onChange={onAiAlertPrefsChange} />
        {homeworkSnapshot && onHomeworkConfigChange && onHomeworkPauseToggle && onHomeworkManualReminder && (
          <HomeworkCompanionPanel
            snapshot={homeworkSnapshot}
            onConfigChange={onHomeworkConfigChange}
            onPauseToggle={onHomeworkPauseToggle}
            onManualReminder={onHomeworkManualReminder}
            onBreakReminder={onHomeworkBreakReminder}
          />
        )}
        <AiLocalApiSettings api={localApi} onEvent={onLocalApiEvent} />
        <AiKeySettings />
        <section className="panel settings-card" aria-labelledby="diagnosticsTitle">
          <h2 id="diagnosticsTitle">诊断与审计</h2>
          <p>导出内容只包含操作类型、时间与结果，不包含令牌或配对码。</p>
          <p className="settings-meta">
            {auditStore
              ? `本地 SQLite · 架构 v${auditStore.schemaVersion} · ${auditStore.path}`
              : "浏览器预览：审计仅保存在本次内存"}
          </p>
          <p className="settings-meta">当前可导出 {auditCount} 条审计记录</p>
          <div className="dialog-actions start">
            <IconButton
              icon={FileDown}
              label={ACTION_COPY.exportAudit.label}
              description={ACTION_COPY.exportAudit.description(auditCount)}
              onClick={onExportAudit}
            />
            <IconButton
              icon={Activity}
              label={ACTION_COPY.exportDiagnostics.label}
              description={ACTION_COPY.exportDiagnostics.description}
              onClick={onExportDiagnostics}
            />
          </div>
          <div className="architecture" aria-label="技术架构">
            <div>
              <strong>React</strong>渲染层
            </div>
            <div>
              <strong>Tauri 2</strong>IPC 边界
            </div>
            <div>
              <strong>Rust core</strong>业务与凭据
            </div>
            <div>
              <strong>WebView2</strong>Windows 运行时
            </div>
          </div>
        </section>
        <section className="panel settings-card" aria-labelledby="performanceSettingsTitle">
          <h2 id="performanceSettingsTitle">性能自检</h2>
          <p>门禁值来自 PRD 第 11 章；启动只测本进程首个可交互帧，事件不含设备到 Console 的网络段。</p>
          <div className="perf-grid">
            <span>冷启动</span>
            <strong>{perf.startupMs === null ? "未采样" : `${perf.startupMs.toFixed(0)} ms`}</strong>
            <span>交互反馈 P95</span>
            <strong>{perf.feedback.count ? `${perf.feedback.p95.toFixed(0)} ms` : "未采样"}</strong>
            <span>事件可见 P95</span>
            <strong>{perf.event.count ? `${perf.event.p95.toFixed(0)} ms` : "未采样"}</strong>
          </div>
          <div className={`notice ${perf.pass ? "" : "warn"}`} role="status" aria-live="polite">
            {perf.pass ? "本轮样本在预算内。" : "样本未全部达到门禁，不能据此宣称验收通过。"}
          </div>
          <div className="dialog-actions start">
            <IconButton
              icon={RefreshCw}
              label={ACTION_COPY.refreshPerformance.label}
              description={ACTION_COPY.refreshPerformance.description}
              onClick={() => setPerf(buildPerformanceReport())}
            />
            <IconButton
              icon={FileDown}
              label={ACTION_COPY.exportPerformance.label}
              description={ACTION_COPY.exportPerformance.description}
              onClick={() => {
                downloadText(
                  "quietsentry-performance.json",
                  JSON.stringify(buildPerformanceReport(), null, 2),
                  "application/json;charset=utf-8",
                );
              }}
            />
          </div>
        </section>
      </div>
    </>
  );
}

function SettingRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <div className="setting-row">
      <div className="setting-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <button
        className="switch"
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        onClick={onChange}
      >
        <span className="switch-track" aria-hidden="true" />
      </button>
    </div>
  );
}
