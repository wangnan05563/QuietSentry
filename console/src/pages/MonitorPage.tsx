import { useEffect, useState } from "react";
import {
  ArrowRight,
  Camera,
  Focus,
  Grid2X2,
  History,
  Link2,
  Maximize2,
  Pause,
  Plus,
  Radio,
  RefreshCw,
  Rows3,
  type LucideIcon,
} from "lucide-react";
import type { AiStateMachine } from "../ai/stateMachine";
import type { Observation, SceneRule } from "../ai/types";
import type { PrivacySummary } from "../ai/privacyStatus";
import type { DailySummary, DailySummaryItem, DailySummaryPrefs } from "../ai/dailySummary";
import { AiQuickStatus } from "../ai/ui/AiQuickStatus";
import { DailySummaryCard } from "../ai/ui/DailySummaryCard";
import { OverlayLayer, type OverlayBox } from "../ai/ui/OverlayLayer";
import { CameraScene } from "../CameraScene";
import { stateAction, stateLabel } from "../crossStatus";
import { roleLabels, stateLabels } from "../data";
import { canPauseCapture } from "../domain";
import { Icon } from "../icons";
import {
  isStreamLive,
  streamStateLabel,
} from "../realDeviceStream";
import { realDeviceStopReasonLabel } from "../realDeviceStore";
import { streamProfile } from "../streamStore";
import type { Device, SecurityEvent } from "../types";
import { IconButton } from "../ui/IconButton";
import { ACTION_COPY } from "../ui/actions";
import { deviceStateTone } from "./statusTone";

export type MonitorLayout = "grid" | "single" | "focus";

export function MonitorPage({
  devices,
  events,
  mode,
  layout,
  onlineCount,
  streamCount,
  cacheUsedGb,
  onMode,
  onLayout,
  onFocus,
  focusId,
  onAdd,
  onSnapshot,
  onStream,
  onStreamEndpoint,
  onPause,
  onOpenEvent,
  onAllEvents,
  aiMachine,
  onAiToggle,
  aiObservations = [],
  aiScenes = [],
  aiEventDeviceMap = {},
  onOpenObservation,
  aiPrivacy,
  aiNow,
  dailySummary,
  dailySummaryPrefs,
  onGenerateDailySummary,
  onDailySummaryPrefsChange,
  onOpenDailySummaryItem,
  onDismissDailySummary,
}: {
  devices: Device[];
  events: SecurityEvent[];
  mode: "live" | "cached";
  layout: MonitorLayout;
  onlineCount: number;
  streamCount: number;
  cacheUsedGb: number;
  onMode: (mode: "live" | "cached") => void;
  onLayout: (layout: MonitorLayout) => void;
  onFocus: (device: Device) => void;
  focusId: number;
  onAdd: () => void;
  onSnapshot: (device: Device) => void;
  onStream: (device: Device) => void;
  onStreamEndpoint: (device: Device) => void;
  onPause: (device: Device) => void;
  onOpenEvent: (event: SecurityEvent) => void;
  onAllEvents: () => void;
  aiMachine: AiStateMachine;
  onAiToggle: (enabled: boolean) => void;
  /** AI 观察（含模型框），用于在实时画面上叠加框与标签。 */
  aiObservations?: Observation[];
  aiScenes?: SceneRule[];
  /** AI 事件 → 设备 ID 的映射（用于把观察叠到对应摄像头画面）。 */
  aiEventDeviceMap?: Record<string, string>;
  /** 点击叠层框时打开对应观察卡片。 */
  onOpenObservation?: (observation: Observation) => void;
  /** 当前模型策略推导出的隐私状态（动态展示 本地/云端/混合）。 */
  aiPrivacy?: PrivacySummary;
  /** 测试注入的当前时刻（用于 >10s 淡出判断）。 */
  aiNow?: number;
  dailySummary?: DailySummary | null;
  dailySummaryPrefs?: DailySummaryPrefs;
  onGenerateDailySummary?: () => void;
  onDailySummaryPrefsChange?: (prefs: DailySummaryPrefs) => void;
  onOpenDailySummaryItem?: (item: DailySummaryItem) => void;
  onDismissDailySummary?: () => void;
}) {
  // AI 总开关状态由状态机驱动：关闭/暂停/降级时隐藏叠层，避免残留框误导用户。
  const [aiPhase, setAiPhase] = useState(aiMachine.phase);
  useEffect(() => aiMachine.subscribe((snapshot) => setAiPhase(snapshot.phase)), [aiMachine]);
  const aiActive = aiPhase === "ready" || aiPhase === "analyzing";
  // 四路同屏是容量上限，不是“只能看前四个”；真实设备优先占位，避免真机配对后落在第 5 个而不可见。
  const monitorDevices = [...devices]
    .sort((left, right) => Number(Boolean(right.real)) - Number(Boolean(left.real)))
    .slice(0, 4);
  const managedTotal = devices.filter((device) => device.real).length;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">本地优先</span> QuietSentry Console
          </div>
          <h1>监控工作台</h1>
          <p>四路本地画面，事件与控制状态在同一处可见。</p>
        </div>
        <div className="head-actions">
          <AiQuickStatus machine={aiMachine} compact onToggle={onAiToggle} privacy={aiPrivacy} />
          <IconButton
            icon={Plus}
            label={ACTION_COPY.monitorAdd.label}
            description={ACTION_COPY.monitorAdd.description}
            tone="primary"
            onClick={onAdd}
          />
        </div>
      </div>
      <div className="metrics" aria-label="监控摘要">
        <Metric label="在线设备" value={onlineCount} suffix={`/ ${managedTotal} 台`} note="只统计真机；离线设备保留最近快照" />
        <Metric label="今日事件" value={events.length} suffix="条" note="均已同步到 Console" />
        <Metric label="缓存占用" value={cacheUsedGb.toFixed(1)} suffix="GB" note="受保护数据不会被覆盖" />
        <Metric label="同屏连接" value={streamCount} suffix="/ 4 路" note="P0 使用 HTTPS + MJPEG" />
      </div>
      {dailySummaryPrefs && onGenerateDailySummary && onDailySummaryPrefsChange && (
        <DailySummaryCard
          summary={dailySummary ?? null}
          prefs={dailySummaryPrefs}
          onGenerate={onGenerateDailySummary}
          onPrefsChange={onDailySummaryPrefsChange}
          onOpenItem={onOpenDailySummaryItem ?? (() => undefined)}
          onDismiss={onDismissDailySummary}
        />
      )}
      <div className="monitor-layout">
        <section className="panel" aria-labelledby="livePanelTitle">
          <div className="panel-head">
            <div>
              <h2 id="livePanelTitle">实时画面</h2>
              <p>默认子码流 · 每台设备最多 5 路并发</p>
            </div>
            <span className="badge ok">Owner 视角</span>
          </div>
          <div className="toolbar">
            <div className="segmented" role="group" aria-label="画面模式">
              <Segment
                active={mode === "live"}
                onClick={() => onMode("live")}
                icon={Radio}
                label={ACTION_COPY.modeLive.label}
                description={ACTION_COPY.modeLive.description}
              />
              <Segment
                active={mode === "cached"}
                onClick={() => onMode("cached")}
                icon={History}
                label={ACTION_COPY.modeCached.label}
                description={ACTION_COPY.modeCached.description}
              />
            </div>
            <div className="segmented" role="group" aria-label="监控布局">
              <Segment
                active={layout === "grid"}
                onClick={() => onLayout("grid")}
                icon={Grid2X2}
                label={ACTION_COPY.layoutQuad.label}
                description={ACTION_COPY.layoutQuad.description}
              />
              <Segment
                active={layout === "single"}
                onClick={() => onLayout("single")}
                icon={Rows3}
                label={ACTION_COPY.layoutColumn.label}
                description={ACTION_COPY.layoutColumn.description}
              />
              <Segment
                active={layout === "focus"}
                onClick={() => onLayout("focus")}
                icon={Focus}
                label={ACTION_COPY.layoutFocus.label}
                description={ACTION_COPY.layoutFocus.description}
              />
            </div>
            <span className="toolbar-note">Esc 关闭弹窗</span>
          </div>
          <div className={`monitor-grid ${layout === "single" ? "single" : ""} ${layout === "focus" ? "focus" : ""}`}>
            {layout === "focus" && (
              <div className="focus-switcher" role="group" aria-label="聚焦设备">
                {monitorDevices.map((device) => (
                  <button
                    key={device.id}
                    type="button"
                    aria-pressed={device.id === focusId}
                    onClick={() => onFocus(device)}
                  >
                    {device.name} · {stateLabels[device.state]} · {stateAction(device.state)}
                  </button>
                ))}
              </div>
            )}
            {monitorDevices.map((device) => {
              const deviceId = String(device.id);
              const observation = aiActive
                ? aiObservations
                    .filter((item) => {
                      if (item.state === "failed" || !item.boxes?.length) return false;
                      const mapped = aiEventDeviceMap[item.eventId] ??
                        events.find((event) => String(event.id) === item.eventId)?.deviceId;
                      return mapped !== undefined && String(mapped) === deviceId;
                    })
                    .sort((left, right) => right.createdAt - left.createdAt)[0]
                : undefined;
              const sceneName = observation
                ? aiScenes.find((scene) => scene.sceneId === observation.sceneId)?.name
                : undefined;
              const overlayBoxes: OverlayBox[] = observation
                ? (observation.boxes ?? []).map((box, index) => ({
                    id: `${observation.id}-${index}`,
                    x: box.x,
                    y: box.y,
                    w: box.w,
                    h: box.h,
                    label: box.label ?? observation.labels[0] ?? "目标",
                    severity: observation.severity,
                    confidence: box.confidence ?? observation.confidence,
                  }))
                : [];
              return (
                <CameraCard
                  key={device.id}
                  device={device}
                  mode={mode}
                  focused={layout === "focus" && device.id === focusId}
                  onFocus={onFocus}
                  onSnapshot={onSnapshot}
                  onStream={onStream}
                  onStreamEndpoint={onStreamEndpoint}
                  onPause={onPause}
                  aiOverlay={
                    aiActive && observation
                      ? {
                          boxes: overlayBoxes,
                          lastAnalyzedAt: observation.createdAt,
                          sceneName,
                          statusText: observation.uncertain ? "AI 不确定，仅供参考" : "AI 已分析当前画面",
                          status: observation.severity === "info" ? "ok" : "warn",
                          now: aiNow,
                          onSelectBox: () => onOpenObservation?.(observation),
                        }
                      : undefined
                  }
                />
              );
            })}
          </div>
        </section>
        <aside className="panel event-panel" aria-labelledby="recentEventsTitle">
          <div className="panel-head">
            <div>
              <h2 id="recentEventsTitle">最近事件</h2>
              <p>设备产生后增量可见</p>
            </div>
            <IconButton
              icon={ArrowRight}
              label={ACTION_COPY.allEvents.label}
              description={ACTION_COPY.allEvents.description}
              size="sm"
              tone="ghost"
              onClick={onAllEvents}
            />
          </div>
          <div className="event-list">
            {events.slice(0, 4).map((event) => {
              const device = devices.find((item) => item.id === event.deviceId);
              return (
                <button className="event-item" type="button" key={event.id} onClick={() => onOpenEvent(event)}>
                  <span className="event-icon">
                    <Icon name={event.type} />
                  </span>
                  <span className="event-copy">
                    <strong>
                      {event.title}
                      {event.locked && <span className="lock-mark"> ●</span>}
                    </strong>
                    <span>
                      {device?.name ?? "未知设备"} · {event.source === "real" ? "真机 · " : ""}置信度 {event.confidence}%
                    </span>
                  </span>
                  <span className="event-time">{event.occurredAt.split(" ")[1] ?? event.occurredAt}</span>
                </button>
              );
            })}
          </div>
        </aside>
      </div>
    </>
  );
}

function Metric({ label, value, suffix, note }: { label: string; value: number | string; suffix: string; note: string }) {
  return (
    <article className="metric">
      <div className="metric-label">{label}</div>
      <div className="metric-value">
        {value}
        <small>{suffix}</small>
      </div>
      <div className="metric-note">{note}</div>
    </article>
  );
}

function Segment({
  active,
  onClick,
  icon,
  label,
  description,
}: {
  active: boolean;
  onClick: () => void;
  icon: LucideIcon;
  label: string;
  description: string;
}) {
  return (
    <IconButton
      icon={icon}
      label={label}
      description={description}
      active={active}
      pressed={active}
      tone="ghost"
      size="sm"
      onClick={onClick}
    />
  );
}

function CameraCard({
  device,
  mode,
  focused,
  onFocus,
  onSnapshot,
  onStream,
  onStreamEndpoint,
  onPause,
  aiOverlay,
}: {
  device: Device;
  mode: "live" | "cached";
  focused: boolean;
  onFocus: (device: Device) => void;
  onSnapshot: (device: Device) => void;
  onStream: (device: Device) => void;
  onStreamEndpoint: (device: Device) => void;
  onPause: (device: Device) => void;
  aiOverlay?: {
    boxes: OverlayBox[];
    lastAnalyzedAt: number;
    sceneName?: string;
    statusText: string;
    status: "ok" | "warn" | "off";
    now?: number;
    onSelectBox?: () => void;
  };
}) {
  const offline = device.state === "offline";
  const realStopped = device.real && device.stoppedReason && device.stoppedReason !== "none";
  // frameCached 只表示 LanFrameHub 里有帧，不代表画面新鲜；真机是否实时由 mode 决定。
  const realLive = device.real && device.deviceMode === "guard" && !realStopped && !offline;
  const streamLive = device.real && isStreamLive(device.streamState);
  const cached = device.real
    ? !realLive
    : mode === "cached" || offline || device.state === "paused" || device.state === "masked";
  const realWaiting = device.real && !device.previewDataUrl && !realStopped && !offline;
  const canPause = canPauseCapture(device);
  const profile = streamProfile(device.stream);

  return (
    <article className={`camera-card ${focused ? "is-focus" : ""}`} aria-label={`${device.name}监控画面`}>
      <div className="camera-head">
        <div className="camera-title">
          <strong>{device.name}</strong>
          <span>
            {device.host}:{device.port}
          </span>
        </div>
        <div className="camera-badges">
          {device.real && (
            <span
              className={`badge ${streamLive ? "ok" : realLive ? "warn" : ""}`}
              title={streamStateLabel(device.streamState, device.streamReason)}
            >
              {streamLive ? "真机实时 · MJPEG" : realLive ? "快照兜底" : "缓存帧"}
            </span>
          )}
          <span className={`badge ${deviceStateTone[device.state]}`} title={`${stateLabel(device.state)}：${stateAction(device.state)}`}>{stateLabels[device.state]}</span>
        </div>
      </div>
      <div className="camera-stage">
        {device.previewDataUrl ? (
          <img
            className="camera-real-frame"
            src={device.previewDataUrl}
            alt={`${device.name}真机画面`}
          />
        ) : (
          <CameraScene kind={device.scene} id={device.id} />
        )}
        {aiOverlay && (
          <OverlayLayer
            boxes={aiOverlay.boxes}
            statusText={aiOverlay.statusText}
            lastAnalyzedAt={aiOverlay.lastAnalyzedAt}
            sceneName={aiOverlay.sceneName}
            active
            status={aiOverlay.status}
            now={aiOverlay.now}
            onSelectBox={() => aiOverlay.onSelectBox?.()}
          />
        )}
        {device.real && !device.previewDataUrl && (
          <div className="camera-overlay-state dark">
            <strong>{offline ? "真机当前未值守" : "等待真机首帧"}</strong>
            <span>{offline ? "可查看最近缓存帧；开始值守后自动恢复实时画面" : "正在通过 /api/live 拉流；失败自动降级 /api/snapshot"}</span>
          </div>
        )}
        {realStopped && (
          <div className="camera-overlay-state dark">
            <strong>设备已停止采集：{realDeviceStopReasonLabel(device.stoppedReason)}</strong>
            <span>这是设备端 PowerGuard 的保护动作，不是 Console 掉线。</span>
            <span>请降温或接电后，在 Android 端重新开始值守。</span>
          </div>
        )}
        {offline && !realStopped && (
          <div className="camera-overlay-state dark">
            <strong>设备离线</strong>
            <span>最近快照 · {device.lastSnapshotAt ?? "暂无"}</span>
            <span>断流退避重连 0.5s→8s；授权/证书错误不自动重试</span>
          </div>
        )}
        {!offline && device.state === "paused" && (
          <div className="camera-overlay-state dark">
            <strong>采集已暂停</strong>
            <span>恢复需在 Android 摄像头端本机确认</span>
          </div>
        )}
        {!offline && device.masked && (
          <div className="camera-overlay-state dark">
            <Icon name="eyeOff" size={26} />
            <strong>设备隐私遮罩中</strong>
            <span>黑屏来自设备端 /api/status 的 masked=true，不是连接故障；Console 不提供开关。</span>
          </div>
        )}
        {realWaiting && <div className="camera-overlay-state dark"><strong>真机画面未到达</strong><span>检查 USB forward 与配对令牌后重试。</span></div>}
        {cached && (device.real ? !realStopped : !offline && device.state !== "paused" && !device.masked) && (
          <div className="cached-label">
            <strong>缓存画面</strong>
            <span>拍摄于 {device.lastSnapshotAt ?? "未知"} · 不是实时帧</span>
          </div>
        )}
        <div className="camera-overlay">
          <span className="stream-meta">
            HTTPS · {device.real ? (device.frameSource === "stream" ? "MJPEG 拉流" : "JPEG 快照") : "MJPEG"} ·{" "}
            {device.real
              ? device.streamFps
                ? `${device.streamFps.toFixed(1)} fps`
                : "1 fps"
              : profile.resolution}
            <br />
            {device.real
              ? `${realLive ? (device.frameSource === "stream" ? "实时流" : "实时快照") : "缓存帧"} · ${device.lastSnapshotAt ?? "等待首帧"}`
              : offline ? "最后在线 13:54" : `${profile.fps} fps · 延迟 ${device.latency}`}
          </span>
          <div className="camera-actions">
            {!focused && (
              <IconButton
                icon={Maximize2}
                label={ACTION_COPY.cameraFocus.label}
                description={ACTION_COPY.cameraFocus.description(device.name)}
                size="sm"
                tone="overlay"
                onClick={() => onFocus(device)}
              />
            )}
            <IconButton
              icon={Camera}
              label={ACTION_COPY.saveSnapshot.label}
              description={ACTION_COPY.saveSnapshot.description(device.name)}
              size="sm"
              tone="overlay"
              onClick={() => onSnapshot(device)}
            />
            {canPause && (
              <IconButton
                icon={Pause}
                label={ACTION_COPY.pauseCapture.label}
                description={ACTION_COPY.pauseCapture.description(device.name)}
                size="sm"
                tone="overlay"
                onClick={() => onPause(device)}
              />
            )}
            <IconButton
              icon={RefreshCw}
              label={ACTION_COPY.switchStream.label}
              description={ACTION_COPY.switchStream.description}
              size="sm"
              tone="overlay"
              disabled={offline}
              onClick={() => onStream(device)}
            />
          </div>
        </div>
      </div>
      <div className="camera-foot">
        <span className={`status-dot ${offline ? "off" : ""}`} />
        {device.real
          ? `真机 ${device.frameSource === "stream" ? "/api/live" : "/api/snapshot"} · ${device.deviceMode ?? "unknown"} · ${realLive ? (device.frameSource === "stream" ? `实时流 ${device.streamFps ? device.streamFps.toFixed(1) + " fps" : ""}` : "实时快照") : "缓存帧"}`
          : offline ? "仅缓存帧" : `${profile.label} · ${device.securityMode === "https-pinned" ? "HTTPS + pin" : "HTTP-only"}`}
        {device.fingerprint ? (
          <span className={`fingerprint-line ${device.fingerprintVerified ? "verified" : ""}`} title={device.fingerprint}>
            指纹 {device.fingerprintVerified ? "已核对" : "待核对"} · {device.fingerprint.slice(0, 19)}…
          </span>
        ) : (
          <span className="fingerprint-line">指纹未记录</span>
        )}
        {device.firstFrameMs !== undefined && <span className="frame-metric">首帧 {device.firstFrameMs} ms</span>}
        {device.masked && <span className="badge warn">设备隐私遮罩</span>}
        <IconButton
          icon={Link2}
          label={ACTION_COPY.mjpegEndpoint.label}
          description={ACTION_COPY.mjpegEndpoint.description}
          size="xs"
          tone="ghost"
          className="foot-icon-button"
          disabled={offline}
          onClick={() => onStreamEndpoint(device)}
        />
        <span className="role">{roleLabels[device.role]}</span>
      </div>
    </article>
  );
}
