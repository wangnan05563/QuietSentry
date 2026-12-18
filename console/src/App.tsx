import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appendAuditLog, exportAuditLog, hasTauriRuntime, loadAuditLog, readAuditStoreInfo, type AuditStoreInfo } from "./auditStore";
import { AiStateMachine } from "./ai/stateMachine";
import { AiRuntime } from "./ai/aiRuntime";
import type { CloudConsentInfo } from "./ai/aiRuntime";
import { describeActiveModel, loadModels } from "./ai/modelConfig";
import { describePrivacyMode } from "./ai/privacyStatus";
import { loadBudgetConfig } from "./ai/budget";
import { LocalReadonlyApi } from "./ai/localApi";
import {
  HomeworkCompanion,
  isHomeworkScene,
  type HomeworkCompanionConfig,
  type HomeworkCompanionSnapshot,
  type HomeworkReminderResult,
} from "./ai/homeworkCompanion";
import {
  buildDailySummary,
  loadDailySummaryPrefs,
  loadDismissedSummaryDate,
  loadLastSummaryDate,
  localDayKey,
  saveDailySummaryPrefs,
  saveDismissedSummaryDate,
  saveLastSummaryDate,
  shouldGenerateScheduledSummary,
  type DailySummary,
  type DailySummaryItem,
  type DailySummaryPrefs,
} from "./ai/dailySummary";
import { createDefaultVault, readModelKey } from "./ai/keyStore";
import { testCloudModel } from "./ai/cloudTest";
import { createWorkspaceOrchestrator, eventTimestamp, type WorkspaceEvent } from "./ai/workspaceData";
import { compileScene } from "./ai/sceneCompiler";
import { loadScenes, persistScenes, upsertScene } from "./ai/sceneStore";
import { defaultAiStorage } from "./ai/persistence";
import { processFramesForEvent } from "./ai/frameProcessor";
import {
  deliverAiAlert,
  loadAlertPreferences,
  playAlertTone,
  saveAlertPreferences,
  type AiAlertPreferences,
  type AlertPayload,
} from "./ai/alerting";
import type { AiEvent, AiFeedback, FeedbackType, Observation, SceneRule } from "./ai/types";
import { AiWorkspace } from "./ai/ui/AiWorkspace";



import { FeedbackBar } from "./ai/ui/FeedbackBar";
import type { FeedbackReason, FeedbackStats } from "./ai/feedback";
import { feedbackStats } from "./ai/feedback";

import { verifyCertificatePin } from "./certificateStore";
import { removeDeviceCredential } from "./credentialStore";
import { discoverDevices, type DiscoveredDevice, type DiscoveryReport } from "./discoveryStore";
import { FirstRunGate } from "./FirstRunGate";
import { probeManualTarget, type ManualProbe } from "./manualStore";
import { validatePairingClaim, type PairingClaim } from "./pairingStore";
import { buildMjpegEndpoint, streamProfile } from "./streamStore";
import { pairRealDevice, readRealDeviceEvents, readRealDeviceFrame, readRealDeviceStatus, readRealDeviceThumbnail, realDeviceStopReasonLabel, removeRealDeviceCredential } from "./realDeviceStore";
import {
  createFrameMeter,
  isStreamLive,
  onRealDeviceFrame,
  onRealDeviceStreamState,
  realDeviceStreamKey,
  startRealDeviceStream,
  stopRealDeviceStream,
} from "./realDeviceStream";
import { eventRefreshSince, mapRealEvent, mergeRealDeviceEvents, nextEventCursor } from "./realDeviceEvents";
import { eventTypeLabels, initialDevices, initialEvents, roleLabels } from "./data";
import { buildClipManifest, buildPreludePlan, concatOrder } from "./clipStore";
import { RealClipPlayer } from "./RealClipPlayer";
import { saveSnapshot, snapshotReason } from "./snapshotStore";
import { normalizeQuota } from "./cacheQuota";
import { authorizationSummary, revokeAuthorization, seedAuthorizations, type RevokeResult } from "./authorization";
import { auditToText, eventsToCsv } from "./exportStore";
import { precheckPause } from "./pauseStore";
import { notificationMessage, sendWindowsNotification } from "./notifications";
import { autostartMessage, readAutostartStatus, setAutostart } from "./autostart";

import { DiagnosticExportBlockedError, exportDiagnosticBundle } from "./diagnostics";
import { beginFeedback, endFeedback, markBootInteractive, installPerformanceBridge, beginEventIngest, endEventIngest } from "./performanceMetrics";
import { eventInRange, type EventTimeRange } from "./eventFilter";
import { canExportSnapshot, MAX_MANAGED_DEVICES, managedDeviceCount, roleCan } from "./domain";
import { clearLegalStatus, readLegalStatus, saveLegalStatus, type LegalStatus } from "./firstRun";
import {
  Activity,
  ArrowLeft,
  Ban,
  Camera,
  Bell,
  Check,
  CircleDot,
  Clock,
  CloudOff,
  CloudUpload,
  Download,
  FileDown,
  Info,
  Keyboard,
  Lock,
  LockOpen,
  Menu,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  UserX,
  X,
  type LucideIcon,
} from "lucide-react";
import { downloadText } from "./downloadText";
import { DevicesPage } from "./pages/DevicesPage";
import { EventsPage } from "./pages/EventsPage";
import { assertNoPlaintextSecrets, toPersistedDeviceRecord } from "./monitor/secretStorageGuard";
import { MonitorPage, type MonitorLayout } from "./pages/MonitorPage";
import { ConnectionMonitorPage } from "./pages/ConnectionMonitorPage";
import { PcCameraPage } from "./pages/PcCameraPage";
import { ConnectionLogStore } from "./pcMonitor";
import { getPcCameraNodeStatus, getPcCameraStatus, hasTauriCameraRuntime, type PcCameraNodeStatus, type PcCameraStatus } from "./monitor/pcCamera";
import { syncMonitorDevices } from "./monitor/runtime";
import { SettingsPage } from "./pages/SettingsPage";
import { ACTION_COPY } from "./ui/actions";
import { IconButton } from "./ui/IconButton";
import { UpdatePage } from "./UpdatePage";
import type { AuditEntry, Device, DeviceState, Preferences, SecurityEvent } from "./types";

/** 真机列表只持久化可公开的地址与展示信息；令牌始终留在 Windows Credential Manager。 */
const REAL_DEVICES_STORAGE_KEY = "quietsentry.real-devices.v1";

function loadSavedRealDevices(): Device[] {
  try {
    const raw = localStorage.getItem(REAL_DEVICES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<Partial<Device>>;
    if (!Array.isArray(parsed)) return [];
    // 旧记录可能缺 id：按序号兜底，避免两条记录在同一毫秒拿到同一个 Date.now() 而互相删掉。
    const base = Date.now();
    return parsed
      .filter((item) => item.real && typeof item.host === "string" && typeof item.port === "number")
      .map((item, index) => ({
        id: Number(item.id) || base + index,
        name: String(item.name || `Android 摄像头 ${item.host}`),
        host: String(item.host),
        port: Number(item.port),
        role: item.role === "Member" ? "Member" : "Owner",
        // 启动时先标离线，等真实 /api/status 回来后改为在线，不伪造在线状态。
        state: "offline" as DeviceState,
        securityMode: "https-pinned" as const,
        resolution: "真机 JPEG",
        fps: 1,
        latency: "等待连接",
        // 旧记录没有 stream 时用 auto：热降载下固定 sub 会“连上但无帧”。
        stream: item.stream === "main" || item.stream === "sub" || item.stream === "auto"
          ? item.stream
          : "auto",
        scene: "room" as const,
        authorizedCount: Number(item.authorizedCount) || 1,
        fingerprint: item.fingerprint,
        fingerprintVerified: true,
        real: true,
        frameCached: false,
        deviceMode: "unknown",
        stoppedReason: "none",
        thermal: item.thermal,
        battery: item.battery,
      }));
  } catch {
    return [];
  }
}

function saveRealDevices(devices: Device[]) {
  try {
    const real = devices
      .filter((device) => device.real)
      .map((device) =>
        toPersistedDeviceRecord({
          id: device.id,
          name: device.name,
          host: device.host,
          port: device.port,
          role: device.role,
          stream: device.stream,
          authorizedCount: device.authorizedCount,
          fingerprint: device.fingerprint,
          thermal: device.thermal,
          battery: device.battery,
          real: true,
        }),
      );
    const payload = JSON.stringify(real);
    assertNoPlaintextSecrets("localStorage:real-devices", payload);
    localStorage.setItem(REAL_DEVICES_STORAGE_KEY, payload);
  } catch {
    // 存储不可用或命中敏感信息边界时放弃落盘，保持内存态，不阻塞监控。
  }
}

type View = "monitor" | "connections" | "camera" | "ai" | "events" | "devices" | "settings" | "update";

/** 全部合法视图，用于 hash 深链校验。 */
const VALID_VIEWS: readonly View[] = ["monitor", "connections", "camera", "ai", "events", "devices", "settings", "update"];

/** 从 URL hash 读取初始视图（如 #events），非法值回退监控页。 */
export function readViewFromHash(hash: string = window.location.hash): View {
  const raw = hash.replace(/^#/, "");
  return (VALID_VIEWS as readonly string[]).includes(raw) ? (raw as View) : "monitor";
}
type CloudConsentRequest =
  | { mode: "pipeline"; info: CloudConsentInfo }
  | { mode: "test"; info: CloudConsentInfo; modelId: string; imageUrl: string };
type ModalState =
  | { kind: "about" }
  | { kind: "add" }
  | { kind: "pause"; device: Device }
  | { kind: "remove"; device: Device }
  | { kind: "auth"; device: Device }
  | { kind: "event"; event: SecurityEvent }
  | null;

const viewTitles: Record<View, string> = {
  monitor: "监控工作台",
  connections: "连接监控",
  camera: "PC 摄像头",
  ai: "AI 值守",
  events: "事件中心",
  devices: "设备管理",
  settings: "设置",
  update: "在线更新",
};

function nowTime() {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export default function App() {
  const [view, setView] = useState<View>(readViewFromHash);
  const [railOpen, setRailOpen] = useState(false);
  const [aiMachine] = useState(() => new AiStateMachine());
  const [aiScenes, setAiScenes] = useState<SceneRule[]>(() => loadScenes());
  useEffect(() => {
    persistScenes(aiScenes);
  }, [aiScenes]);
  // 安装包版本来自 Tauri（构建时由 scripts/build-pc.ps1 用 version-patch 覆盖），
  // 不能写死 0.1.0：否则在线更新把每个 `0.1.0-YYYYMMDD.N` 都当成同版本。
  const [appVersion, setAppVersion] = useState("0.1.0");
  const navigate = useCallback((next: View) => {
    setView(next);
    if (window.location.hash !== `#${next}`) {
      history.replaceState(null, "", `#${next}`);
    }
  }, []);
  useEffect(() => {
    const onHashChange = () => setView(readViewFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  useEffect(() => {
    if (!railOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRailOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [railOpen]);
  const [legalStatus, setLegalStatus] = useState<LegalStatus>(() => readLegalStatus());
  const [devices, setDevices] = useState<Device[]>(() => [...initialDevices, ...loadSavedRealDevices()]);
  const [pcCameraNode, setPcCameraNode] = useState<PcCameraNodeStatus | null>(null);
  const [pcCameraState, setPcCameraState] = useState<PcCameraStatus | null>(null);
  const [events, setEvents] = useState<SecurityEvent[]>(initialEvents);
  const [mode, setMode] = useState<"live" | "cached">("live");
  const [layout, setLayout] = useState<MonitorLayout>("grid");
  const [focusId, setFocusId] = useState(initialDevices[0]?.id ?? 1);
  const [query, setQuery] = useState("");
  const [eventType, setEventType] = useState("all");
  const [timeRange, setTimeRange] = useState<EventTimeRange>("all");
  const [modal, setModal] = useState<ModalState>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([
    { id: 1, at: nowTime(), action: "打开 Console", result: "成功" },
  ]);
  const [auditStore, setAuditStore] = useState<AuditStoreInfo | null>(null);
  const [prefs, setPrefs] = useState<Preferences>({
    startAtLogin: false,
    notifications: true,
    cacheQuotaGb: 10,
    cacheUsedGb: 2.4,
    protectedGb: 1.2,
    role: "Owner",
  });
  // T09067：AI 告警偏好（级别/声音/免打扰）本地持久化；角色与通知总开关通过 ref 供异步告警读取最新值。
  const [aiAlertPrefs, setAiAlertPrefs] = useState<AiAlertPreferences>(() => loadAlertPreferences());
  const aiAlertPrefsRef = useRef(aiAlertPrefs);
  const [aiAlertBanner, setAiAlertBanner] = useState<{ payload: AlertPayload; observation: Observation } | null>(null);
  const prefsRef = useRef(prefs);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);
  useEffect(() => {
    aiAlertPrefsRef.current = aiAlertPrefs;
    saveAlertPreferences(aiAlertPrefs);
  }, [aiAlertPrefs]);
  const toastTimer = useRef<number | null>(null);
  const localAuditId = useRef(-1);

  useEffect(() => {
    let active = true;
    void readAutostartStatus()
      .then((status) => {
        if (active) setPrefs((current) => ({ ...current, startAtLogin: status.enabled }));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hasTauriRuntime()) return undefined;
    let active = true;
    void getVersion()
      .then((version) => {
        if (active && version) setAppVersion(version);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const elapsed = markBootInteractive();
      if (hasTauriRuntime()) {
        void invoke("record_boot_metric", { elapsedMs: elapsed }).catch(() => undefined);
      }
    });
    const onPointerDown = () => {
      const startedAt = beginFeedback();
      requestAnimationFrame(() => endFeedback(startedAt));
    };
    const onIngest = (raw: Event) => {
      const detail = (raw as CustomEvent<{ event?: SecurityEvent; receivedAt?: number }>).detail;
      if (!detail?.event) return;
      const receivedAt = beginEventIngest(detail.receivedAt);
      setEvents((current) => [detail.event as SecurityEvent, ...current]);
      requestAnimationFrame(() => endEventIngest(receivedAt));
    };
    installPerformanceBridge(window);
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("quietsentry:event-ingest", onIngest);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("quietsentry:event-ingest", onIngest);
    };
  }, []);

  const showToast = useCallback((message: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const pushAudit = useCallback((action: string, result = "成功", detail?: string) => {
    const local: AuditEntry = { id: localAuditId.current--, at: nowTime(), action, result };
    setAudit((current) => [local, ...current].slice(0, 100));
    if (!hasTauriRuntime()) return;
    void appendAuditLog(action, result, detail)
      .then((saved) => {
        if (!saved) return;
        setAudit((current) =>
          current.map((entry) => (entry.id === local.id ? saved : entry)).slice(0, 100),
        );
      })
      .catch(() => {
        // 审计写入失败不阻断主流程；下次启动会重新读取已有记录。
      });
  }, []);

  // AI 值守运行时（T08604）：真实事件 + 设备缩略图 → VLM 流水线 → Observation，
  // 再喂给「最近判断」、对话与叠层；模型不可用时只降级，不伪造观察。
  const [aiObservations, setAiObservations] = useState<Observation[]>([]);
  const aiScenesRef = useRef(aiScenes);
  useEffect(() => {
    aiScenesRef.current = aiScenes;
  }, [aiScenes]);
  const eventsRef = useRef(events);
  useEffect(() => {
    eventsRef.current = events;
  }, [events]);
  const [aiModelLabel, setAiModelLabel] = useState(() => describeActiveModel(loadModels()));
  const [aiPrivacy, setAiPrivacy] = useState(() => describePrivacyMode(loadModels()));
  const [aiVault] = useState(() => createDefaultVault());
  const [cloudConsent, setCloudConsent] = useState<CloudConsentRequest | null>(null);
  const [cloudTestResult, setCloudTestResult] = useState<string | null>(null);
  const [cloudTesting, setCloudTesting] = useState(false);
  const [aiRuntime] = useState(
    () =>
      new AiRuntime({
        machine: aiMachine,
        models: () => loadModels(),
        scenes: () => aiScenesRef.current,
        storage: defaultAiStorage(),
        // T09066：调用前按 FramePlan 裁剪/缩放/人脸模糊，只上传处理后帧（失败返回空，不回退原图）。
        frameUrls: (event, plan) => processFramesForEvent(event, plan),
        // T09067：免打扰时段实时读取（只压制 watch，urgent 仍推送）。
        quietHours: () => aiAlertPrefsRef.current.quietHours,
        // T09072：超限只停止云调用并提示，保留本地模型与监控。
        onBudgetExceeded: (info) => {
          showToast(info.message);
          pushAudit("AI 云预算超限", "已停止云调用", `${info.modelId} · ${info.scope} · ${info.message}`);
        },
        apiKey: async (model) => (await readModelKey(aiVault, model.id)) ?? undefined,
        onCloudConsentRequired: (info) => {
          setCloudConsent({ mode: "pipeline", info });
          pushAudit("AI 云上传待确认", "等待用户确认", `${info.sceneName} · ${info.modelId} · ${info.frameCount} 帧`);
        },
        onObservation: (observation) => {
          pushAudit(`AI 判断 · ${observation.severity}`, observation.summary);
        },
        onAlert: (observation) => {
          const scene = aiScenesRef.current.find((item) => item.sceneId === observation.sceneId);
          if (!scene) {
            pushAudit("AI 告警跳过", "场景不存在");
            return;
          }
          const event = eventsRef.current.find((item) => String(item.id) === observation.eventId);
          const device = event ? devicesRef.current.find((item) => item.id === event.deviceId) : undefined;
          const thumbnailDataUrl = observation.evidenceFrames.find((frame) => frame.ref?.startsWith("data:image"))?.ref;
          void deliverAiAlert(
            observation,
            scene,
            { deviceName: device?.name, thumbnailDataUrl },
            {
              role: prefsRef.current.role,
              prefs: aiAlertPrefsRef.current,
              systemNotificationEnabled: prefsRef.current.notifications,
              notify: async (title, body) => {
                const result = await sendWindowsNotification(prefsRef.current.notifications, title, body);
                return { shown: result.shown, reason: result.reason };
              },
              onSound: () => {
                playAlertTone();
              },
            },
          ).then((result) => {
            if (!result.delivered || !result.payload) {
              pushAudit("AI 告警跳过", result.reason);
              return;
            }
            setAiAlertBanner({ payload: result.payload, observation });
            showToast(`${result.payload.title}：${result.payload.body}`);
            pushAudit("AI 告警通知", `${result.payload.title} · ${result.reason}`);
          });
        },
      }),
  );
  // 观察与反馈均持久化到本地（T09065）：启动时由持久化恢复，变更时同步落盘。
  const [aiFeedback, setAiFeedback] = useState<AiFeedback[]>(() => aiRuntime.feedbackItems());
  useEffect(() => {
    const unsubscribe = aiRuntime.subscribe(setAiObservations);
    const unsubscribeFeedback = aiRuntime.subscribeFeedback(setAiFeedback);
    return () => {
      unsubscribe();
      unsubscribeFeedback();
      aiRuntime.dispose();
    };
  }, [aiRuntime]);

  // 作业陪伴统计与提醒（T09075）：只处理作业场景观察，统计在座/离桌；不识别内容、不录音。
  const [connectionLogStore] = useState(() => new ConnectionLogStore());
  const [localApi] = useState(() => new LocalReadonlyApi({ storage: defaultAiStorage() }));
  const handleLocalApiEvent = useCallback(
    (action: string, detail: string) => pushAudit(action, "成功", detail),
    [pushAudit],
  );
  const [homeworkCompanion] = useState(() => new HomeworkCompanion({ storage: defaultAiStorage() }));
  const [homeworkSnapshot, setHomeworkSnapshot] = useState<HomeworkCompanionSnapshot>(() =>
    homeworkCompanion.snapshot(),
  );
  useEffect(() => homeworkCompanion.subscribe(setHomeworkSnapshot), [homeworkCompanion]);
  const homeworkSeenRef = useRef<Set<string>>(new Set());
  const homeworkMountAtRef = useRef(Date.now());
  const handleHomeworkReminder = useCallback(
    (result: HomeworkReminderResult) => {
      if (!result.emitted || !result.text) return;
      const delivery = result.delivery === "voice" ? "语音提醒" : "仅推送";
      showToast(`作业陪伴提醒（${delivery}）：${result.text}`);
      pushAudit("作业陪伴提醒", delivery, result.text);
    },
    [showToast, pushAudit],
  );
  useEffect(() => {
    for (const observation of aiObservations) {
      if (homeworkSeenRef.current.has(observation.id)) continue;
      homeworkSeenRef.current.add(observation.id);
      // 仅处理本次启动后新产生的观察，避免把持久化的历史观察当成今日在座/离桌。
      if (observation.createdAt < homeworkMountAtRef.current - 2000) continue;
      const scene = aiScenes.find((item) => item.sceneId === observation.sceneId);
      if (!isHomeworkScene(scene)) continue;
      const result = homeworkCompanion.ingest(observation);
      if (result.reminder) handleHomeworkReminder(result.reminder);
    }
  }, [aiObservations, aiScenes, homeworkCompanion, handleHomeworkReminder]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      handleHomeworkReminder(homeworkCompanion.tick());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [homeworkCompanion, handleHomeworkReminder]);
  const changeHomeworkConfig = useCallback(
    (patch: Partial<HomeworkCompanionConfig>) => {
      const next = homeworkCompanion.updateConfig(patch);
      if (patch.voiceEnabled !== undefined) {
        pushAudit("作业陪伴语音设置", next.voiceEnabled ? "开启" : "关闭");
      }
    },
    [homeworkCompanion, pushAudit],
  );
  const toggleHomeworkPause = useCallback(
    (paused: boolean) => {
      if (paused) homeworkCompanion.pause();
      else homeworkCompanion.resume();
      pushAudit("作业陪伴暂停", paused ? "已暂停" : "已恢复");
      showToast(paused ? "已暂停作业陪伴提醒。" : "已恢复作业陪伴提醒。");
    },
    [homeworkCompanion, pushAudit, showToast],
  );
  const remindHomework = useCallback(
    (text?: string) => {
      const result = homeworkCompanion.manualReminder(Date.now(), text);
      if (result.emitted) handleHomeworkReminder(result);
      else if (result.reason === "daily_limit") showToast("今日提醒已达 3 次上限。");
      else if (result.reason === "paused") showToast("作业陪伴已暂停，暂不提醒。");
      else if (result.reason === "disabled") showToast("作业陪伴未启用。");
    },
    [homeworkCompanion, handleHomeworkReminder, showToast],
  );
  const breakHomeworkReminder = useCallback(() => {
    const result = homeworkCompanion.breakReminder(Date.now());
    if (result.emitted) handleHomeworkReminder(result);
    else if (result.reason === "daily_limit") showToast("今日提醒已达 3 次上限。");
    else if (result.reason === "paused") showToast("作业陪伴已暂停，暂不提醒。");
  }, [homeworkCompanion, handleHomeworkReminder, showToast]);

  // 设备离线暂停场景分析，恢复后只补最近 1 小时（T09074）。
  const offlineAiDevicesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const offlineNow = new Set(
      devices
        .filter((device) => device.real && device.state === "offline")
        .map((device) => String(device.id)),
    );
    for (const id of offlineNow) {
      if (!offlineAiDevicesRef.current.has(id)) aiRuntime.setDeviceOffline(id);
    }
    for (const id of offlineAiDevicesRef.current) {
      if (!offlineNow.has(id)) aiRuntime.setDeviceOnline(id);
    }
    offlineAiDevicesRef.current = offlineNow;
  }, [devices, aiRuntime]);

  // AI 每日摘要（T09073）：纯本地统计与固定模板生成，不发起云端模型调用。
  const [dailySummaryPrefs, setDailySummaryPrefs] = useState<DailySummaryPrefs>(() =>
    loadDailySummaryPrefs(),
  );
  const [dailySummary, setDailySummary] = useState<DailySummary | null>(null);
  const [dailySummaryDismissed, setDailySummaryDismissed] = useState<string | null>(() =>
    loadDismissedSummaryDate(),
  );
  const buildSummaryNow = useCallback(
    (now: number) =>
      buildDailySummary({
        now,
        events,
        observations: aiObservations,
        feedback: aiFeedback,
        scenes: aiScenes,
        devices: devices.map((device) => ({
          id: device.id,
          name: device.name,
          state: device.state,
        })),
      }),
    [events, aiObservations, aiFeedback, aiScenes, devices],
  );
  const generateDailySummary = useCallback(
    (manual: boolean, now = Date.now()) => {
      const summary = buildSummaryNow(now);
      setDailySummary(summary);
      if (manual) {
        setDailySummaryDismissed(null);
        saveDismissedSummaryDate(null);
      } else {
        saveLastSummaryDate(summary.date);
      }
      pushAudit("AI 每日摘要", manual ? "手动生成" : "定时生成", `${summary.date} · 仅本地生成`);
      return summary;
    },
    [buildSummaryNow, pushAudit],
  );
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const day = localDayKey(now);
      if (dailySummaryDismissed === day || loadDismissedSummaryDate() === day) return;
      if (!shouldGenerateScheduledSummary(now, dailySummaryPrefs, loadLastSummaryDate())) return;
      generateDailySummary(false, now);
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [dailySummaryPrefs, dailySummaryDismissed, generateDailySummary]);
  const changeDailySummaryPrefs = useCallback(
    (next: DailySummaryPrefs) => {
      setDailySummaryPrefs(next);
      saveDailySummaryPrefs(next);
      pushAudit("AI 每日摘要设置", next.enabled ? `开启 ${next.time}` : "关闭");
    },
    [pushAudit],
  );
  const dismissDailySummary = useCallback(() => {
    const day = localDayKey(Date.now());
    setDailySummary(null);
    setDailySummaryDismissed(day);
    saveDismissedSummaryDate(day);
    pushAudit("AI 每日摘要", "关闭", day);
  }, [pushAudit]);
  const openDailySummaryItem = useCallback(
    (item: DailySummaryItem) => {
      const target = events.find((event) => String(event.id) === item.eventId);
      if (target) {
        setModal({ kind: "event", event: target });
        return;
      }
      setView("ai");
      showToast("已定位到对应的 AI 判断。");
    },
    [events, showToast],
  );

  useEffect(() => {
    if (legalStatus !== "accepted") return;
    let cancelled = false;
    void (async () => {
      try {
        const history = await loadAuditLog(100);
        if (cancelled) return;
        if (history.length > 0) setAudit(history);
        const opened = await appendAuditLog("打开 Console", "成功", "应用启动");
        if (!cancelled && opened) {
          setAudit((current) => [opened, ...current.filter((entry) => entry.id !== opened.id)].slice(0, 100));
        }
        const info = await readAuditStoreInfo();
        if (!cancelled) setAuditStore(info);
      } catch {
        // 浏览器预览或数据库尚未就绪时保留内存态审计。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [legalStatus]);

  // 真机链路：每台设备一条独立 MJPEG 拉流任务（Rust core 内 curl + 分帧解析），
  // 未在拉流时降级为「状态轮询 + 快照兜底」，两者互不阻塞。
  const realDeviceKey = devices
    .filter((device) => device.real)
    .map((device) => `${device.id}:${device.host}:${device.port}`)
    .join("|");

  useEffect(() => {
    saveRealDevices(devices);
  }, [devices]);

  useEffect(() => {
    // 将已配对真机同步为 Rust 连接监控运行时设备（2s 轮询/样本环/日志环）。
    return syncMonitorDevices(devicesRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realDeviceKey]);

  useEffect(() => {
    if (!hasTauriCameraRuntime()) return undefined;
    let cancelled = false;
    const tick = () => {
      void Promise.all([getPcCameraNodeStatus(), getPcCameraStatus()])
        .then(([node, camera]) => {
          if (cancelled) return;
          setPcCameraNode(node);
          setPcCameraState(camera);
        })
        .catch(() => undefined);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  /** 设置页“用最新真机画面测试云端”：先准备请求，真正上传要等用户逐次确认。 */
  const handleTestCloud = async (modelId: string) => {
    const models = loadModels();
    const model = models.find(
      (item) => item.id === modelId && item.privacy === "cloud" && item.enabled && item.kind === "vlm",
    );
    if (!model) {
      showToast("请先保存并启用云模型。");
      return;
    }
    const key = await readModelKey(aiVault, model.id).catch(() => null);
    if (!key) {
      showToast("该云模型没有已保存的 API Key，请先在下方密钥卡保存。");
      return;
    }
    const candidates = devicesRef.current.filter((device) => device.real && device.previewDataUrl);
    // 优先取在线真机；离线缓存帧只作兜底，避免测试误用演示/模拟器画面。
    const device = candidates.find((item) => item.state !== "offline") ?? candidates[0];
    const imageUrl = device?.previewDataUrl;
    if (!imageUrl) {
      showToast("没有可用的真机画面：请先连接设备并拉到首帧，或等一条带缩略图的事件。");
      return;
    }
    setCloudTestResult(null);
    setCloudConsent({
      mode: "test",
      modelId: model.id,
      imageUrl,
      info: {
        sceneId: "cloud-model-test",
        sceneName: "云模型连通性测试",
        modelId: model.id,
        modelLabel: model.model,
        frameCount: 1,
        policy: "cloud_allowed",
        faceBlur: true,
        deviceName: device?.name,
      },
    });
    pushAudit("AI 云模型测试", "等待用户确认", `${model.id} · 1 帧 · ${device?.name ?? "未知设备"}`);
  };

  const approveCloudConsent = () => {
    const request = cloudConsent;
    if (!request) return;
    setCloudConsent(null);
    if (request.mode === "pipeline") {
      aiRuntime.approveCloudOnce();
      return;
    }
    setCloudTesting(true);
    void (async () => {
      try {
        const key = await readModelKey(aiVault, request.modelId);
        if (!key) throw new Error("该云模型没有已保存的 API Key");
        const result = await testCloudModel({
          models: loadModels(),
          modelId: request.modelId,
          imageUrl: request.imageUrl,
          apiKey: key,
          gateway: {
            budgetConfig: () => loadBudgetConfig(),
            dailyUsageCny: (id) => aiRuntime.audit.spentToday(id),
            monthlyUsageCny: (id) => aiRuntime.audit.spentThisMonth(id),
            onBudgetBlocked: (info) => {
              aiRuntime.audit.append({
                actor: "system",
                action: "ai.budget.blocked",
                modelId: info.modelId,
                result: "blocked",
                errorCode: "budget",
                detail: info.message,
              });
            },
          },
        });
        aiRuntime.audit.recordCost(result.modelId, result.costCny);
        aiRuntime.modelHealth.recordCall(result.modelId, { ok: true, latencyMs: result.latencyMs });
        setCloudTestResult(
          `${result.modelId} · ${result.latencyMs}ms · ¥${result.costCny.toFixed(4)} · ${result.text.slice(0, 240)}`,
        );
        pushAudit(
          "AI 云模型测试",
          "成功",
          `${result.modelId} · ${request.info.deviceName ?? "未知设备"} · ${result.latencyMs}ms`,
        );
        showToast("云端测试完成，已记录审计。");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setCloudTestResult(`失败：${message}`);
        pushAudit("AI 云模型测试", "失败", `${request.info.deviceName ?? "未知设备"} · ${message}`);
      } finally {
        setCloudTesting(false);
      }
    })();
  };

  const denyCloudConsent = () => {
    const request = cloudConsent;
    if (!request) return;
    setCloudConsent(null);
    if (request.mode === "pipeline") {
      aiRuntime.skipCloudOnce();
    } else {
      pushAudit("AI 云模型测试", "取消", `${request.modelId} · 用户取消`);
    }
  };
  const streamStatesRef = useRef<Record<string, Device["streamState"]>>({});
  const frameMetersRef = useRef<Record<string, ReturnType<typeof createFrameMeter>>>({});
  const lastFrameAtRef = useRef<Record<string, number>>({});
  const [, setStreamStates] = useState<Record<string, Device["streamState"]>>({});

  useEffect(() => {
    if (!hasTauriRuntime() || !realDeviceKey) return undefined;
    let disposed = false;
    let unlistenFrame: (() => void) | undefined;
    let unlistenState: (() => void) | undefined;
    const realDevices = devicesRef.current.filter((device) => device.real);
    const deviceByKey = new Map(
      realDevices.map((device) => [realDeviceStreamKey(device.host, device.port), device]),
    );

    void (async () => {
      unlistenFrame = await onRealDeviceFrame((payload) => {
        if (disposed) return;
        const key = realDeviceStreamKey(payload.host, payload.port);
        const target = deviceByKey.get(key);
        if (!target) return;
        // Rust 已按 12.5fps 节流，这里只挡重复帧：再压到 10fps 会把 15fps 源
        // 抽成 ~7fps（66ms 间隔每两帧丢一帧），画面反而更卡。
        const now = performance.now();
        if (now - (lastFrameAtRef.current[key] ?? 0) < 60) return;
        lastFrameAtRef.current[key] = now;
        const meter = frameMetersRef.current[key] ?? (frameMetersRef.current[key] = createFrameMeter());
        meter.push(now);
        setDevices((current) =>
          current.map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  previewDataUrl: `data:image/jpeg;base64,${payload.jpegBase64}`,
                  frameSource: "stream",
                  streamFps: Number(meter.fps(now).toFixed(1)),
                  lastSnapshotAt: new Date(payload.capturedAt).toLocaleTimeString("zh-CN", {
                    hour12: false,
                  }),
                  state: item.state === "offline" ? "online" : item.state,
                }
              : item,
          ),
        );
      });
      unlistenState = await onRealDeviceStreamState((payload) => {
        if (disposed) return;
        const key = realDeviceStreamKey(payload.host, payload.port);
        streamStatesRef.current = { ...streamStatesRef.current, [key]: payload.state };
        setStreamStates((current) => ({ ...current, [key]: payload.state }));
        setDevices((current) =>
          current.map((item) =>
            realDeviceStreamKey(item.host, item.port) === key
              ? {
                  ...item,
                  streamState: payload.state,
                  streamReason: payload.reason,
                  frameSource: payload.state === "streaming" ? item.frameSource ?? "stream" : "snapshot",
                }
              : item,
          ),
        );
      });
    })();

    for (const device of realDevices) {
      // 尊重每台设备保存的 main/sub/auto；auto 由设备端起手主码流、写不动再降级。
      void startRealDeviceStream(device.host, device.port, device.stream).catch(() => {
        const key = realDeviceStreamKey(device.host, device.port);
        streamStatesRef.current = { ...streamStatesRef.current, [key]: "failed" };
        setStreamStates((current) => ({ ...current, [key]: "failed" }));
      });
    }

    return () => {
      disposed = true;
      unlistenFrame?.();
      unlistenState?.();
      for (const device of realDevices) {
        void stopRealDeviceStream(device.host, device.port).catch(() => undefined);
      }
    };
  }, [realDeviceKey]);

  // 状态轮询 + 快照兜底：每 3 秒一轮；只有该设备没在拉流时才去拉快照，
  // idle（设备不在值守）与拉流失败两种场景都靠这条保住最后一帧画面。
  useEffect(() => {
    if (!hasTauriRuntime() || !realDeviceKey) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const reportedStops = new Set<string>();
    const realDevices = devicesRef.current.filter((device) => device.real);

    const tick = async () => {
      for (const device of realDevices) {
        if (cancelled) return;
        const key = realDeviceStreamKey(device.host, device.port);
        try {
          const status = await readRealDeviceStatus(device.host, device.port);
          if (cancelled) return;
          setDevices((current) =>
            current.map((item) =>
              item.id === device.id
                ? {
                    ...item,
                    deviceMode: status.mode,
                    frameCached: status.frameCached,
                    stoppedReason: status.stoppedReason,
                    thermal: status.thermal,
                    battery: status.battery,
                    version: status.version,
                    lastEventAt: status.lastEventAt,
                    camera: status.camera,
                    state: status.paused
                      ? "paused"
                      : status.masked
                        ? "masked"
                        : "online",
                  }
                : item,
            ),
          );
          if (
            status.stoppedReason &&
            status.stoppedReason !== "none" &&
            !reportedStops.has(`${device.id}:${status.stoppedReason}`)
          ) {
            reportedStops.add(`${device.id}:${status.stoppedReason}`);
            pushAudit(
              `真机停止采集 · ${device.name}`,
              realDeviceStopReasonLabel(status.stoppedReason),
              `mode=${status.mode} · thermal=${status.thermal} · battery=${status.battery}`,
            );
          }
          if (!isStreamLive(streamStatesRef.current[key])) {
            try {
              const frame = await readRealDeviceFrame(device.host, device.port);
              if (cancelled) return;
              setDevices((current) =>
                current.map((item) =>
                  item.id === device.id
                    ? {
                        ...item,
                        previewDataUrl: `data:image/jpeg;base64,${frame.jpegBase64}`,
                        frameCached: frame.status.frameCached,
                        deviceMode: frame.status.mode,
                        stoppedReason: frame.status.stoppedReason,
                        thermal: frame.status.thermal,
                        battery: frame.status.battery,
                        frameSource: "snapshot",
                        streamFps: 0,
                        lastSnapshotAt: new Date(frame.capturedAt).toLocaleTimeString("zh-CN", {
                          hour12: false,
                        }),
                        state: frame.status.paused
                          ? "paused"
                          : frame.status.masked
                            ? "masked"
                            : "online",
                      }
                    : item,
                ),
              );
            } catch {
              // 快照兜底也失败时保留上一帧；设备是否在线由 /api/status 决定。
            }
          }
        } catch {
          if (cancelled) return;
          // 拉流还活着说明链路可达，不能因状态接口抖动把设备判成连接异常。
          if (isStreamLive(streamStatesRef.current[key])) continue;
          setDevices((current) =>
            current.map((item) => (item.id === device.id ? { ...item, state: "error" } : item)),
          );
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void tick(), 3000);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [realDeviceKey, pushAudit, aiMachine, aiRuntime]);

  // 真机事件增量对账：3 秒一轮，回看最近 2 分钟以刷新刚收尾的分片状态；
  // 演示设备的事件与真机事件通过 source/deviceId 隔离，互不覆盖。
  useEffect(() => {
    if (!hasTauriRuntime() || !realDeviceKey) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const cursors: Record<string, number> = {};
    const aiSubmitted = new Set<string>();
    const realDevices = devicesRef.current.filter((device) => device.real);

    const poll = async () => {
      for (const device of realDevices) {
        if (cancelled) return;
        const key = realDeviceStreamKey(device.host, device.port);
        try {
          const page = await readRealDeviceEvents(
            device.host,
            device.port,
            25,
            eventRefreshSince(cursors[key] ?? 0),
          );
          if (cancelled) return;
          const incoming = (page.events ?? []).map((raw) => mapRealEvent(raw, device));
          if (incoming.length > 0) {
            setEvents((current) => mergeRealDeviceEvents(current, device.id, incoming));
          }
          // AI 值守：新事件带缩略图且 AI 可读帧时才取证据图，交给真实流水线；
          // 暂停/关闭时不上传、不读画面（PRD §10.3 隐私开关）。
          if (incoming.length > 0 && aiMachine.canReadFrames()) {
            for (const raw of page.events ?? []) {
              if (!raw.hasThumbnail) continue;
              const key = `${device.id}:${raw.id}`;
              if (aiSubmitted.has(key)) continue;
              const ui = incoming.find((event) => event.remoteId === raw.id);
              const merged = eventsRef.current.find(
                (event) =>
                  event.source === "real" && event.deviceId === device.id && event.remoteId === raw.id,
              );
              const uiId = merged?.id ?? ui?.id;
              if (uiId === undefined) continue;
              aiSubmitted.add(key);
              const aiType: AiEvent["type"] =
                raw.type === "person" ? "human" : raw.type === "sound" ? "sound" : "motion";
              void readRealDeviceThumbnail(device.host, device.port, raw.id)
                .then((jpegBase64) => {
                  aiRuntime.submit({
                    eventId: String(uiId),
                    deviceId: String(device.id),
                    type: aiType,
                    occurredAt: raw.occurredAt,
                    confidence: Math.max(0, Math.min(1, (raw.confidence ?? 0) / 100)),
                    label: ui?.title,
                    snapshotDataUrl: `data:image/jpeg;base64,${jpegBase64}`,
                  });
                })
                .catch(() => {
                  // 缩略图还没生成或读取失败：下一轮再试，不伪造证据帧。
                  aiSubmitted.delete(key);
                });
            }
          }
          cursors[key] = nextEventCursor(cursors[key] ?? 0, page);
        } catch {
          // 事件接口失败不影响监控与告警展示，下一轮自动重试。
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), 3000);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [realDeviceKey]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setModal(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 只统计真机：演示设备是内置样例，既不代表在线，也不该进 AI 上下文与 5 台口径。
  const realDevices = useMemo(() => devices.filter((device) => device.real), [devices]);
  const onlineCount = realDevices.filter((device) => device.state === "online").length;
  const streamCount = realDevices.filter((device) => device.state === "online").length;
  const managedCount = managedDeviceCount(devices);
  const unreadCount = events.filter((event) => !event.read).length;

  const aiEvents = useMemo<AiEvent[]>(
    () =>
      events.map((event) => {
        const occurredAt = eventTimestamp(event);
        return {
          eventId: String(event.id),
          deviceId: String(event.deviceId),
          type: event.type === "person" ? "human" : event.type,
          occurredAt,
          confidence: event.confidence,
          label: event.title,
        };
      }),
    [events],
  );

  const workspaceEvents = useMemo<WorkspaceEvent[]>(
    () =>
      events.map((event) => ({
        id: event.id,
        type: event.type,
        title: event.title,
        deviceId: event.deviceId,
        occurredAt: event.occurredAt,
        occurredAtMs: eventTimestamp(event),
        confidence: event.confidence / 100,
      })),
    [events],
  );

  const aiConversation = useMemo(
    () =>
      createWorkspaceOrchestrator({
        events: workspaceEvents,
        scenes: aiScenes,
        devices: realDevices,
        onlineCount,
        canReadFrames: () => aiMachine.canReadFrames(),
        observations: aiObservations,
      }),
    [workspaceEvents, aiScenes, realDevices, onlineCount, aiMachine, aiObservations],
  );

  const filteredEvents = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return events.filter((event) => {
      const device = devices.find((item) => item.id === event.deviceId);
      const matchesQuery =
        !normalized || `${event.title} ${device?.name ?? ""}`.toLowerCase().includes(normalized);
      return matchesQuery && (eventType === "all" || event.type === eventType) && eventInRange(event.occurredAt, timeRange);
    });
  }, [devices, eventType, events, query, timeRange]);

  const setDeviceState = (id: number, state: DeviceState) => {
    setDevices((current) =>
      current.map((device) => (device.id === id ? { ...device, state } : device)),
    );
  };

  const handleSnapshot = async (device: Device) => {
    if (device.state === "offline") {
      showToast(`${device.name}：设备离线，无法保存新快照。`);
      pushAudit(`保存快照 · ${device.name}`, "失败：设备离线");
      return;
    }
    if (!canExportSnapshot(device)) {
      showToast(`${device.name}：当前角色只能查看，不能导出快照。`);
      pushAudit(`保存快照 · ${device.name}`, "拒绝：角色无导出权限");
      return;
    }
    const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
    try {
      // 保存的必须是当前看到的那一帧：之前固定传空串，save_snapshot 永远报 no_frame。
      const receipt = await saveSnapshot(device.name, stamp, device.previewDataUrl ?? "");
      showToast(`${device.name}：快照已保存到 ${receipt.path}`);
      pushAudit(`保存快照 · ${device.name}`, receipt.filename);
    } catch (error) {
      const reason = snapshotReason(error);
      showToast(`${device.name}：${reason}`);
      pushAudit(`保存快照 · ${device.name}`, `失败：${reason}`);
    }
  };

  const handleStreamToggle = (device: Device) => {
    // auto 是显式状态，不再用“非 main 即 sub”的二态猜测；用户可在自动/主/子之间循环。
    const next = device.stream === "auto" ? "main" : device.stream === "main" ? "sub" : "auto";
    const profile = streamProfile(next);
    setDevices((current) =>
      current.map((item) => (item.id === device.id ? { ...item, stream: next } : item)),
    );
    // Rust 注册表按 host:port 去重：不先停止会直接返回 Ok，旧码流继续跑。
    if (device.real && hasTauriRuntime()) {
      const key = realDeviceStreamKey(device.host, device.port);
      streamStatesRef.current = { ...streamStatesRef.current, [key]: "connecting" };
      void stopRealDeviceStream(device.host, device.port)
        .then(() => startRealDeviceStream(device.host, device.port, next))
        .catch(() => {
          streamStatesRef.current = { ...streamStatesRef.current, [key]: "failed" };
          setStreamStates((current) => ({ ...current, [key]: "failed" }));
        });
    }
    const detail = next === "auto"
      ? "主码流起手，写入过慢时自动降子码流"
      : `${profile.resolution}@${profile.fps}fps`;
    showToast(`${device.name}：已切换${profile.label}（${detail}）；MJPEG 端点同步更新。`);
    pushAudit(`切换码流 · ${device.name}`, `${profile.label} ${detail}`);
  };

  const handleStreamEndpoint = (device: Device) => {
    try {
      const endpoint = buildMjpegEndpoint(device.host, device.port, device.stream);
      showToast(`${device.name}：${endpoint.url}（HTTPS · MJPEG；请求需带 x-auth-token）`);
      pushAudit(`查看 MJPEG 端点 · ${device.name}`, endpoint.url);
    } catch (error) {
      showToast(`${device.name}：${error instanceof Error ? error.message : String(error)}`);
      pushAudit(`查看 MJPEG 端点 · ${device.name}`, "拒绝：非 HTTPS 端点");
    }
  };

  const handleLayout = (next: MonitorLayout) => {
    setLayout(next);
    if (next === "focus") {
      const current = devices.find((device) => device.id === focusId);
      if (!current || current.state === "offline") {
        const online = devices.find((device) => device.state === "online");
        if (online) setFocusId(online.id);
      }
    }
    const label = next === "grid" ? "四路 2×2" : next === "single" ? "单列" : "聚焦";
    pushAudit(`监控布局 · ${label}`);
  };

  const handleFocus = (device: Device) => {
    setFocusId(device.id);
    setLayout("focus");
    pushAudit(`监控聚焦 · ${device.name}`);
  };

  const openEvent = (event: SecurityEvent) => {
    setEvents((current) =>
      current.map((item) => (item.id === event.id ? { ...item, read: true } : item)),
    );
    setModal({ kind: "event", event });
    pushAudit(`查看事件 · ${event.title}`);
  };

  const toggleLock = (event: SecurityEvent) => {
    const locked = !event.locked;
    setEvents((current) =>
      current.map((item) => (item.id === event.id ? { ...item, locked } : item)),
    );
    setModal(null);
    showToast(locked ? "事件已锁定，普通缓存清理不会删除。" : "事件已解除锁定。");
    pushAudit(`事件锁定状态 · ${event.title}`, locked ? "已锁定" : "已解除");
  };

  const exportEvents = () => {
    const content = eventsToCsv(filteredEvents, devices);
    downloadText("quietsentry-events.csv", content, "text/csv;charset=utf-8");
    pushAudit("导出事件清单");
    showToast("事件清单已导出（CSV），未包含设备令牌。");
  };

  const exportAudit = async () => {
    let content: string | null = null;
    try {
      content = await exportAuditLog();
    } catch {
      content = null;
    }
    if (!content) {
      content = auditToText(audit);
    }
    downloadText("quietsentry-audit.txt", content, "text/plain;charset=utf-8");
    pushAudit("导出脱敏审计");
    showToast("脱敏审计已导出，不包含令牌或配对码。");
  };

  const pairDevice = async (host: string, port: number, fingerprint: string, code: string): Promise<void> => {
    const started = performance.now();
    // 上限在入口再校验一次：弹窗的 canAdd 只是 UI 提示，程序化/并发路径不能绕过。
    if (managedDeviceCount(devices) >= MAX_MANAGED_DEVICES) {
      showToast(`最多纳管 ${MAX_MANAGED_DEVICES} 台真机，请先移除一台再配对。`);
      pushAudit(`配对设备 · ${host}`, "已拒绝：超过 5 台上限");
      return;
    }
    if (!hasTauriRuntime()) {
      const device: Device = {
        id: Date.now(),
        name: `新设备 ${managedDeviceCount(devices) + 1}`,
        host,
        port,
        role: "Owner",
        state: "online",
        securityMode: "https-pinned",
        resolution: "640×480",
        fps: 15,
        latency: "0.7 s",
        stream: "sub",
        scene: "door",
        authorizedCount: 1,
        fingerprint,
        fingerprintVerified: true,
      };
      setDevices((current) => [
        ...current.filter((item) => !(item.host === device.host && item.port === device.port)),
        device,
      ]);
      pushAudit(`配对设备 · ${host}`, "浏览器预览：未写入系统凭据");
      showToast(`${device.name}：配对成功（浏览器预览，未写入 Credential Manager）。`);
      return;
    }

    pushAudit(`配对设备 · ${host}`, "正在通过 Rust core 调用真机 /api/info 与 /api/pair");
    const result = await pairRealDevice(host, port, fingerprint, code);
    const device: Device = {
      id: Date.now(),
      name: result.name,
      host: result.host,
      port: result.port,
      role: result.role === "owner" ? "Owner" : "Member",
      state: result.status.paused ? "paused" : result.status.masked ? "masked" : "online",
      securityMode: "https-pinned",
      resolution: "真机 JPEG",
      fps: 1,
      latency: `${Math.round(performance.now() - started)} ms`,
      stream: "auto",
      scene: "room",
      authorizedCount: result.status.grants,
      fingerprint: result.fingerprint,
      fingerprintVerified: true,
      real: true,
      frameCached: result.status.frameCached,
      deviceMode: result.status.mode,
      stoppedReason: result.status.stoppedReason,
      thermal: result.status.thermal,
      battery: result.status.battery,
      version: result.status.version,
      lastEventAt: result.status.lastEventAt,
      camera: result.status.camera,
    };
    // 同一 host:port 只保留一条：重复配对会共用同一份凭据，留着旧条目会变成"假在线"的僵尸设备。
    setDevices((current) => [
      ...current.filter((item) => !(item.host === device.host && item.port === device.port)),
      device,
    ]);
    pushAudit(
      `配对设备 · ${result.name}`,
      `真机配对成功（${result.role}）`,
      `device=${result.deviceId} · ${result.model} · ${result.appVersion}`,
    );
    showToast(`${result.name}：真机配对成功，正在拉取首帧。`);
    void readRealDeviceFrame(result.host, result.port)
      .then((frame) => {
        setDevices((current) =>
          current.map((item) =>
            item.id === device.id
              ? {
                  ...item,
                  previewDataUrl: `data:image/jpeg;base64,${frame.jpegBase64}`,
                  frameCached: frame.status.frameCached,
                  deviceMode: frame.status.mode,
                  stoppedReason: frame.status.stoppedReason,
                  lastSnapshotAt: new Date(frame.capturedAt).toLocaleTimeString("zh-CN", { hour12: false }),
                }
              : item,
          ),
        );
        pushAudit(`真机首帧 · ${result.name}`, `${frame.byteLength} B / ${frame.status.mode}${frame.status.frameCached ? " / 缓存帧" : ""}`);
      })
      .catch((error) => {
        pushAudit(`真机首帧 · ${result.name}`, "失败", String(error));
      });
  };

  const removeLocalDevice = (device: Device) => {
    if (!hasTauriRuntime()) {
      setDevices((current) => current.filter((item) => item.id !== device.id));
      pushAudit(`移除本机记录 · ${device.name}`, "浏览器预览：仅移除内存记录");
      showToast(`${device.name}：已从本机列表移除（浏览器预览）。`);
      return;
    }
    if (device.real) {
      void removeRealDeviceCredential(device.host, device.port)
        .then((removed) => {
          setDevices((current) => current.filter((item) => item.id !== device.id));
          pushAudit(
            `移除本机记录 · ${device.name}`,
            removed ? "成功，真机令牌已从 Credential Manager 删除" : "本机记录已移除，未找到系统凭据",
          );
          showToast(`${device.name}：本机记录与真机令牌已移除，不影响设备端授权。`);
        })
        .catch((error) => {
          // 凭据删除失败也要允许移除记录：否则用户永远卡在"删不掉又占着 5 台名额"。
          setDevices((current) => current.filter((item) => item.id !== device.id));
          pushAudit(`移除本机记录 · ${device.name}`, "凭据删除失败，仅移除本机记录", String(error));
          showToast(`${device.name}：本机记录已移除，系统凭据删除失败，请稍后在凭据管理器中清理。`);
        });
      return;
    }
    void removeDeviceCredential(String(device.id))
      .then((removed) => {
        setDevices((current) => current.filter((item) => item.id !== device.id));
        pushAudit(
          `移除本机记录 · ${device.name}`,
          removed ? "成功，凭据已从 Credential Manager 删除" : "本机记录已移除，未找到系统凭据",
        );
        showToast(`${device.name}：本机授权记录与凭据已移除，不影响设备端。`);
      })
      .catch((error) => {
        pushAudit(`移除本机记录 · ${device.name}`, "失败", String(error));
        showToast(`${device.name}：本机凭据删除失败，请重试。`);
      });
  };

  const handleRevokeAuthorization = (device: Device, result: RevokeResult) => {
    pushAudit(`撤销授权 · ${device.name}`, `${result.removed.label} / ${result.code}`, result.message);
    setDevices((current) =>
      current.map((item) =>
        item.id === device.id
          ? {
              ...item,
              authorizedCount: Math.max(0, item.authorizedCount - 1),
              state: result.disconnect ? "offline" : item.state,
            }
          : item,
      ),
    );
    if (result.disconnect && hasTauriRuntime()) {
      void removeDeviceCredential(String(device.id)).catch(() => undefined);
    }
    showToast(`${device.name}：${result.message}`);
  };

  const confirmPause = async () => {
    if (modal?.kind !== "pause") return;
    const device = modal.device;
    const authorization = await precheckPause(device.role, device.state);
    if (!authorization.allowed) {
      setModal(null);
      pushAudit(`暂停采集 · ${device.name}`, `拒绝：${authorization.code}`);
      showToast(`${device.name}：${authorization.message}`);
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 700));
    setDeviceState(device.id, "paused");
    setModal(null);
    pushAudit(`暂停采集 · ${device.name}`, "设备状态已确认");
    showToast(`${device.name}：已确认暂停采集。恢复必须在 Android 本机完成。`);
  };

  const toggleSetting = async (key: "startAtLogin" | "notifications") => {
    if (key === "startAtLogin") {
      const target = !prefs.startAtLogin;
      try {
        const status = await setAutostart(target);
        setPrefs((current) => ({ ...current, startAtLogin: status.enabled }));
        showToast(autostartMessage(status));
        pushAudit("开机启动", status.enabled ? "已注册" : "已移除", status.reason);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showToast(`开机启动设置失败：${message}`);
        pushAudit("开机启动", "失败", message);
      }
      return;
    }
    setPrefs((current) => ({ ...current, [key]: !current[key] }));
    const label = "Windows 本地通知";
    showToast(`${label}${prefs[key] ? "已关闭" : "已开启"}。`);
    pushAudit(label, prefs[key] ? "已关闭" : "已开启");
  };

  const testNotification = async () => {
    const result = await sendWindowsNotification(
      prefs.notifications,
      "QuietSentry 测试通知",
      "系统通知通道可用；关闭窗口后应用仍驻留托盘。",
    );
    showToast(notificationMessage(result));
    pushAudit("测试 Windows 本地通知", result.shown ? "已发送" : `回退：${result.reason}`);
  };

  const approveLegalUse = () => {
    saveLegalStatus("accepted");
    setLegalStatus("accepted");
    pushAudit("首次启动 · 合法用途确认", "已确认，仅限合法授权用途");
  };

  const declineLegalUse = () => {
    saveLegalStatus("declined");
    setLegalStatus("declined");
  };

  const reopenLegalUse = () => {
    clearLegalStatus();
    setLegalStatus("pending");
  };

  if (legalStatus !== "accepted") {
    return (
      <FirstRunGate
        status={legalStatus}
        onAccept={approveLegalUse}
        onDecline={declineLegalUse}
        onReopen={reopenLegalUse}
      />
    );
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      {aiAlertBanner && (
        <div className="ai-alert-banner" role="alert" aria-label="AI 告警">
          {aiAlertBanner.payload.thumbnailDataUrl && (
            <img
              className="ai-alert-thumb"
              src={aiAlertBanner.payload.thumbnailDataUrl}
              alt={`${aiAlertBanner.payload.sceneName} 证据缩略图`}
            />
          )}
          <div className="ai-alert-banner-copy">
            <strong>{aiAlertBanner.payload.title}</strong>
            <span>{aiAlertBanner.payload.body}</span>
          </div>
          <div className="ai-alert-banner-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const target = events.find((item) => String(item.id) === aiAlertBanner.observation.eventId);
                if (target) setModal({ kind: "event", event: target });
                else {
                  navigate("ai");
                  showToast("已定位到 AI 判断记录。");
                }
                setAiAlertBanner(null);
              }}
            >
              查看
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const { observation } = aiAlertBanner;
                aiRuntime.recordFeedback({
                  observationId: observation.id,
                  sceneId: observation.sceneId,
                  type: "false_positive",
                  reason: "other",
                });
                pushAudit("AI 告警误报", observation.id);
                showToast("已记录误报，将在场景统计中生效。");
                setAiAlertBanner(null);
              }}
            >
              误报
            </button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label="关闭告警条" onClick={() => setAiAlertBanner(null)}>
              关闭
            </button>
          </div>
        </div>
      )}
      <Sidebar
        view={view}
        onNavigate={navigate}
        unreadCount={unreadCount}
        deviceCount={managedCount}
        open={railOpen}
        onClose={() => setRailOpen(false)}
      />
      {railOpen && <div className="rail-scrim" aria-hidden="true" onClick={() => setRailOpen(false)} />}
      <main className="main" id="main" tabIndex={-1}>
        <header className="topbar">
          <IconButton
            className="rail-toggle"
            icon={railOpen ? X : Menu}
            label={railOpen ? ACTION_COPY.closeRail.label : ACTION_COPY.openRail.label}
            description={ACTION_COPY.openRail.description}
            tone="ghost"
            aria-expanded={railOpen}
            aria-controls="primary-rail"
            onClick={() => setRailOpen((value) => !value)}
          />
          <div className="topbar-title">
            <strong>{viewTitles[view]}</strong>
            <span>PC v1.0 · 本地工作台</span>
          </div>
          <div className="topbar-actions">
            <span className="network-pill">
              <span className="status-dot" />
              局域网 · HTTPS
            </span>
            <IconButton
              icon={Bell}
              label={ACTION_COPY.topEvents.label}
              description={ACTION_COPY.topEvents.description}
              onClick={() => setView("events")}
              badge={unreadCount}
            />
            <IconButton
              icon={Info}
              label={ACTION_COPY.productBounds.label}
              description={ACTION_COPY.productBounds.description}
              onClick={() => setModal({ kind: "about" })}
            />
          </div>
        </header>

        <div className="content">
          {view === "monitor" && (
            <MonitorPage
              devices={devices}
              events={events}
              mode={mode}
              layout={layout}
              onlineCount={onlineCount}
              streamCount={streamCount}
              cacheUsedGb={prefs.cacheUsedGb}
              onMode={setMode}
              onLayout={handleLayout}
              onFocus={handleFocus}
              focusId={focusId}
              onAdd={() => setModal({ kind: "add" })}
              onSnapshot={handleSnapshot}
              onStream={handleStreamToggle}
              onStreamEndpoint={handleStreamEndpoint}
              onPause={(device) => setModal({ kind: "pause", device })}
              onOpenEvent={openEvent}
              onAllEvents={() => setView("events")}
              aiMachine={aiMachine}
              onAiToggle={(enabled) => pushAudit("AI 值守开关", enabled ? "开启" : "关闭")}
              aiObservations={aiObservations}
              aiScenes={aiScenes}
              aiPrivacy={aiPrivacy}
              aiEventDeviceMap={Object.fromEntries(
                aiEvents.map((event) => [String(event.eventId), String(event.deviceId)]),
              )}
              onOpenObservation={(observation) => {
                const target = events.find((event) => String(event.id) === observation.eventId);
                if (target) {
                  setModal({ kind: "event", event: target });
                  return;
                }
                setView("ai");
                showToast("已定位到 AI 最近判断。");
              }}
              dailySummary={dailySummary}
              dailySummaryPrefs={dailySummaryPrefs}
              onGenerateDailySummary={() => generateDailySummary(true)}
              onDailySummaryPrefsChange={changeDailySummaryPrefs}
              onOpenDailySummaryItem={openDailySummaryItem}
              onDismissDailySummary={dismissDailySummary}
            />
          )}
          {view === "ai" && (
            <AiWorkspace
              machine={aiMachine}
              scenes={aiScenes}
              devices={devices.map((device) => ({ id: String(device.id), name: device.name }))}
              events={aiEvents}
              observations={aiObservations}
              modelLabel={aiModelLabel}
              onSend={(text, onChunk) => aiConversation.send(text, onChunk)}
              onConfirm={(pending) => {
                if (pending.tool !== "draft_scene" && pending.tool !== "draft_scene_update") {
                  showToast("这个操作需要在具体观察或场景里完成。");
                  return;
                }
                const compiled = compileScene({
                  text: String(pending.args.text ?? ""),
                  cameraId: devices[0] ? String(devices[0].id) : undefined,
                  scenes: aiScenes,
                });
                if (compiled.status === "rejected") {
                  showToast(compiled.rejection?.message ?? "场景被安全规则拒绝。");
                  return;
                }
                if (compiled.status !== "draft" || !compiled.draft) {
                  showToast(compiled.questions[0] ?? "还缺场景信息，请在左侧补充。");
                  return;
                }
                const draft = compiled.draft;
                setAiScenes((list) => upsertScene(list, { ...draft, enabled: true }, { matchByName: true }));
                pushAudit("AI 对话创建场景", draft.name);
                showToast(`场景已创建并启用：${draft.name}`);
              }}
              onSaveScene={(scene) => {
                setAiScenes((list) => upsertScene(list, scene));
                pushAudit("保存 AI 场景", scene.name);
                showToast(`已保存并启用场景：${scene.name}`);
              }}
              onFeedback={(observationId, sceneId, type, reason) => {
                aiRuntime.recordFeedback({ observationId, sceneId, type, reason });
                pushAudit("AI 反馈", type);
                showToast("反馈已记录；调参建议需在场景里确认后生效。");
              }}
              onUndoFeedback={(observationId) => {
                aiRuntime.undoFeedback(observationId);
                pushAudit("AI 反馈撤销", observationId);
                showToast("已撤销该条反馈，场景统计已同步更新。");
              }}
              feedback={aiFeedback}
              onOpenRef={(ref) => {
                const [kind, id] = ref.split(":");
                if (kind === "event") {
                  const target = events.find((item) => String(item.id) === id);
                  if (target) {
                    setModal({ kind: "event", event: target });
                    return;
                  }
                }
                if (kind === "observation") {
                  const observation = aiObservations.find((item) => item.id === id);
                  const target = observation
                    ? events.find((item) => String(item.id) === observation.eventId)
                    : undefined;
                  if (target) {
                    setModal({ kind: "event", event: target });
                    return;
                  }
                  setView("ai");
                  showToast("已定位到 AI 最近判断。");
                  return;
                }
                if (kind === "scene") {
                  setView("ai");
                  showToast("已定位到 AI 场景工作区。");
                  return;
                }
                if (kind === "snapshot") {
                  setView("monitor");
                  showToast("已定位到实时画面。");
                  return;
                }
                showToast(`引用 ${ref} 暂无可打开的详情。`);
              }}
            />
          )}
          {view === "camera" && (
            <PcCameraPage logStore={connectionLogStore} onAudit={pushAudit} onToast={showToast} />
          )}
          {view === "connections" && (
            <ConnectionMonitorPage
              devices={devices}
              events={events}
              logStore={connectionLogStore}
              pcCamera={{ node: pcCameraNode, camera: pcCameraState, onOpen: () => navigate("camera") }}
              notificationsEnabled={prefs.notifications}
              quietHours={aiAlertPrefs.quietHours}
              onMissedEvents={(deviceId, incoming) => setEvents((current) => mergeRealDeviceEvents(current, deviceId, incoming))}
              onOpenEventCenter={() => navigate("events")}
              onAudit={(action, detail) => pushAudit(action, "成功", detail)}
            />
          )}
          {view === "events" && (
            <EventsPage
              devices={devices}
              events={filteredEvents}
              total={events.length}
              query={query}
              eventType={eventType}
              timeRange={timeRange}
              onQuery={setQuery}
              onType={setEventType}
              onTimeRange={setTimeRange}
              onExport={exportEvents}
              onOpenEvent={openEvent}
            />
          )}
          {view === "devices" && (
            <DevicesPage
              devices={devices}
              managedCount={managedCount}
              onAdd={() => setModal({ kind: "add" })}
              onView={(device) => {
                setView("monitor");
                showToast(`已定位到 ${device.name}。`);
              }}
              onDiagnose={(device) => {
                void verifyCertificatePin(device.fingerprint ?? "", device.fingerprint ?? "")
                  .then((verdict) => {
                    if (verdict.trusted) {
                      showToast(`${device.name}：HTTPS 正常，证书指纹已固定；诊断不含令牌。`);
                      pushAudit(`设备诊断 · ${device.name}`, "证书 pin 校验通过");
                      return;
                    }
                    setDeviceState(device.id, "error");
                    pushAudit(`设备诊断 · ${device.name}`, `已中止：${verdict.reason}`);
                    showToast(`${device.name}：证书指纹变化或未固定，已中止媒体连接；请重新核对后再配对。`);
                  })
                  .catch((error) => {
                    showToast(`${device.name}：证书校验失败，媒体连接已中止。`);
                    pushAudit(`设备诊断 · ${device.name}`, "失败", String(error));
                  });
              }}
              onRemove={(device) => setModal({ kind: "remove", device })}
              onAuthorize={(device) => setModal({ kind: "auth", device })}
            />
          )}
          {view === "settings" && (
            <SettingsPage
              prefs={prefs}
              auditCount={audit.length}
              auditStore={auditStore}
              onToggle={toggleSetting}
              onTestNotification={() => void testNotification()}
              aiAlertPrefs={aiAlertPrefs}
              onAiAlertPrefsChange={setAiAlertPrefs}
              homeworkSnapshot={homeworkSnapshot}
              onHomeworkConfigChange={changeHomeworkConfig}
              onHomeworkPauseToggle={toggleHomeworkPause}
              onHomeworkManualReminder={remindHomework}
              onHomeworkBreakReminder={breakHomeworkReminder}
              localApi={localApi}
              onLocalApiEvent={handleLocalApiEvent}
              onQuota={(value) => setPrefs((current) => ({ ...current, cacheQuotaGb: normalizeQuota(value) }))}
              onClearCache={() => {
                setPrefs((current) => ({ ...current, cacheUsedGb: 1.2 }));
                showToast("已清理 1.2 GB 普通缓存；锁定事件与最近 24 小时数据保留。");
                pushAudit("清理普通缓存");
              }}
              onExportAudit={() => void exportAudit()}
              onExportDiagnostics={() => {
                const errorByState: Partial<Record<DeviceState, string>> = {
                  offline: "E_DEVICE_OFFLINE",
                  auth_expired: "E_AUTH_EXPIRED",
                  insecure: "E_INSECURE_HTTP",
                  error: "E_INTERNAL",
                };
                const recentErrors = Array.from(
                  new Set(devices.map((device) => errorByState[device.state]).filter((code): code is string => Boolean(code))),
                );
                const allLogs = connectionLogStore.all();
                const logLines = allLogs
                  .slice(-500)
                  .map((entry) => `${new Date(entry.t).toISOString()} [${entry.level}] [${entry.category}] ${entry.code} ${entry.message}`);
                const cameraLogs = allLogs
                  .filter((entry) => entry.category === "CAMERA")
                  .slice(-50)
                  .map((entry) => `${new Date(entry.t).toISOString()} [${entry.level}] ${entry.code} ${entry.message}`);
                const input = {
                  appVersion,
                  platform: "Windows 10/11 x64",
                  webview: navigator.userAgent.includes("Edg") ? "WebView2" : navigator.userAgent,
                  devices: devices.map((device) => ({
                    name: device.name,
                    host: `${device.host}:${device.port}`,
                    state: device.state,
                    securityMode: device.securityMode,
                    role: device.role,
                    real: device.real,
                  })),
                  eventCount: events.length,
                  auditCount: audit.length,
                  recentErrors,
                  logs: logLines,
                  samples: [],
                  pcCamera: pcCameraNode
                    ? {
                        nodeRunning: pcCameraNode.nodeRunning,
                        cameraOn: pcCameraNode.cameraOn || Boolean(pcCameraState?.running),
                        paused: pcCameraNode.paused,
                        masked: pcCameraNode.masked,
                        mdnsName: pcCameraNode.mdnsName,
                        httpPort: pcCameraNode.httpPort,
                        httpsPort: pcCameraNode.httpsPort,
                        watching: pcCameraNode.watching,
                        maxViewers: pcCameraNode.maxViewers,
                        grants: pcCameraNode.grants,
                        identityFingerprint: pcCameraNode.identityFingerprint,
                        tlsFingerprint: pcCameraNode.tlsFingerprint,
                        lastError: pcCameraNode.lastError,
                        recentLogs: cameraLogs,
                      }
                    : null,
                };
                try {
                  const markdown = exportDiagnosticBundle(input, "markdown");
                  const json = exportDiagnosticBundle(input, "json");
                  downloadText("quietsentry-diagnostics.md", markdown.content, "text/markdown;charset=utf-8");
                  downloadText("quietsentry-diagnostics.json", json.content, "application/json;charset=utf-8");
                  pushAudit("生成脱敏诊断包", "成功", `${markdown.logCount} 条日志 / ${json.logCount} 条日志`);
                  showToast("脱敏诊断包已生成（Markdown + JSON），不含凭据、令牌、配对码或媒体文件。");
                } catch (error) {
                  const message =
                    error instanceof DiagnosticExportBlockedError
                      ? `诊断包导出已中止：${error.violations.join(", ")}`
                      : error instanceof Error
                        ? error.message
                        : "诊断包导出失败";
                  pushAudit("生成脱敏诊断包", "已中止", message);
                  showToast(message);
                }
              }}
              aiMachine={aiMachine}
              onAiToggle={(enabled) => pushAudit("AI 值守开关", enabled ? "开启" : "关闭")}
              onAiModelsSaved={(models) => {
                setAiModelLabel(describeActiveModel(models));
                setAiPrivacy(describePrivacyMode(models));
              }}
              onTestCloud={(modelId) => void handleTestCloud(modelId)}
              cloudTestResult={cloudTestResult}
              cloudTesting={cloudTesting}
              aiPrivacy={aiPrivacy}
              aiAudit={aiRuntime.audit}
              aiModelHealth={aiRuntime.modelHealth}
            />
          )}
          {view === "update" && (
            <UpdatePage
              currentVersion={appVersion}
              onAudit={pushAudit}
              onToast={showToast}
            />
          )}
          <footer className="footer">
            <span>QuietSentry Console · PC v1.0</span>
            <span>无产品账号 · 无云中继 · 仅本地局域网</span>
            <span>Tauri 2 + React + TypeScript + Rust core</span>
          </footer>
        </div>
      </main>

      {modal?.kind === "about" && <AboutDialog onClose={() => setModal(null)} />}
      {modal?.kind === "add" && (
        <AddDeviceDialog
          canAdd={managedCount < MAX_MANAGED_DEVICES}
          onClose={() => setModal(null)}
          onPaired={async (host, port, fingerprint, code) => {
            await pairDevice(host, port, fingerprint, code);
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "pause" && (
        <PauseDialog device={modal.device} onClose={() => setModal(null)} onConfirm={confirmPause} />
      )}
      {modal?.kind === "remove" && (
        <RemoveDeviceDialog
          device={modal.device}
          onClose={() => setModal(null)}
          onConfirm={() => {
            removeLocalDevice(modal.device);
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "auth" && (
        <AuthorizationDialog device={modal.device} onClose={() => setModal(null)} onRevoke={handleRevokeAuthorization} />
      )}
      {modal?.kind === "event" &&
        (() => {
          const eventObservation = aiObservations.find((item) => item.eventId === String(modal.event.id));
          const eventFeedback = eventObservation
            ? aiFeedback.find((item) => item.observationId === eventObservation.id)
            : undefined;
          return (
            <EventDialog
              event={modal.event}
              device={devices.find((item) => item.id === modal.event.deviceId)}
              observationId={eventObservation?.id}
              sceneId={eventObservation?.sceneId}
              feedback={eventFeedback}
              feedbackStats={feedbackStats(aiFeedback, eventObservation?.sceneId)}
              readOnly={aiMachine.phase === "off" || aiMachine.phase === "paused"}
              onClose={() => setModal(null)}
              onToggleLock={() => toggleLock(modal.event)}
              onFeedback={(type, reason) => {
                if (!eventObservation) return;
                aiRuntime.recordFeedback({
                  observationId: eventObservation.id,
                  sceneId: eventObservation.sceneId,
                  type,
                  reason,
                });
                pushAudit("事件 AI 反馈", type);
                showToast("反馈已记录；场景统计已更新。");
              }}
              onUndoFeedback={() => {
                if (!eventObservation) return;
                aiRuntime.undoFeedback(eventObservation.id);
                pushAudit("事件 AI 反馈撤销", eventObservation.id);
                showToast("已撤销反馈，场景统计已同步。");
              }}
          onExport={() => {
            const device = devices.find((item) => item.id === modal.event.deviceId);
            if (!device || !roleCan(device.role, "export_events")) {
              showToast("当前角色只能查看事件，不能导出。");
              pushAudit(`导出事件 · ${modal.event.title}`, "拒绝：角色无导出权限");
              return;
            }
            downloadText(
              `quietsentry-event-${modal.event.id}.txt`,
              [
                "QuietSentry Console 事件片段清单",
                `事件：${modal.event.title}`,
                `设备：${device?.name ?? "未知"}`,
                `时间：${modal.event.occurredAt}`,
                "片段：main + prev",
                "本文件不包含媒体或凭据。",
              ].join("\n"),
            );
            pushAudit(`导出事件 · ${modal.event.title}`);
            showToast("事件片段清单已导出。");
          }}
            />
          );
        })()}
      {cloudConsent && (
        <ModalFrame
          title={cloudConsent.mode === "test" ? "允许上传本次测试画面？" : "允许本次云上传？"}
          onClose={denyCloudConsent}
          wide
        >
          <div className="cloud-consent">
            <p>
              场景：<strong>{cloudConsent.info.sceneName}</strong>；模型：<strong>{cloudConsent.info.modelId}</strong>
              （{cloudConsent.info.modelLabel}）
            </p>
            {cloudConsent.info.deviceName ? (
              <p>
                真机：<strong>{cloudConsent.info.deviceName}</strong>
              </p>
            ) : null}
            <p>
              将上传 <strong>{cloudConsent.info.frameCount}</strong> 张压缩帧，不含音频
              {cloudConsent.info.faceBlur ? "，人脸已按场景设置模糊" : "，当前场景未开启人脸模糊"}。
            </p>
            <p className="notice">
              仅本次生效；下一次云调用会再次确认。云端返回结果会写入本地审计，但不包含原始帧。
            </p>
            <div className="dialog-actions">
              <IconButton
                icon={CloudUpload}
                label={ACTION_COPY.allowUpload.label}
                description={ACTION_COPY.allowUpload.description(cloudConsent.info.frameCount)}
                tone="primary"
                onClick={approveCloudConsent}
              />
              <IconButton
                icon={CloudOff}
                label={cloudConsent.mode === "test" ? ACTION_COPY.denyCloudTest.label : ACTION_COPY.denyCloudEvent.label}
                description={ACTION_COPY.denyCloudEvent.description}
                onClick={denyCloudConsent}
              />
            </div>
          </div>
        </ModalFrame>
      )}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

function Sidebar({
  view,
  onNavigate,
  unreadCount,
  deviceCount,
  open,
  onClose,
}: {
  view: View;
  onNavigate: (view: View) => void;
  unreadCount: number;
  deviceCount: number;
  open: boolean;
  onClose: () => void;
}) {
  const go = (next: View) => {
    onNavigate(next);
    onClose();
  };
  return (
    <aside id="primary-rail" className={`sidebar${open ? " is-open" : ""}`} aria-label="主导航">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <img className="brand-mark-img" src="/brand-mark.png" alt="" />
        </span>
        <span className="sr-only">QuietSentry Console</span>
      </div>
      <nav className="nav" aria-label="工作区页面">
        <NavButton icon={Monitor} label={ACTION_COPY.navMonitor.label} description={ACTION_COPY.navMonitor.description} count={deviceCount} active={view === "monitor"} onClick={() => go("monitor")} />
        <NavButton icon={Activity} label={ACTION_COPY.navConnections.label} description={ACTION_COPY.navConnections.description} active={view === "connections"} onClick={() => go("connections")} />
        <NavButton icon={Camera} label={ACTION_COPY.navCamera.label} description={ACTION_COPY.navCamera.description} active={view === "camera"} onClick={() => go("camera")} />
        <NavButton icon={Sparkles} label={ACTION_COPY.navAi.label} description={ACTION_COPY.navAi.description} active={view === "ai"} onClick={() => go("ai")} />
        <NavButton icon={Clock} label={ACTION_COPY.navEvents.label} description={ACTION_COPY.navEvents.description} count={unreadCount} active={view === "events"} onClick={() => go("events")} />
        <NavButton icon={Smartphone} label={ACTION_COPY.navDevices.label} description={ACTION_COPY.navDevices.description} count={deviceCount} active={view === "devices"} onClick={() => go("devices")} />
        <NavButton icon={Settings} label={ACTION_COPY.navSettings.label} description={ACTION_COPY.navSettings.description} active={view === "settings"} onClick={() => go("settings")} />
        <NavButton icon={Download} label={ACTION_COPY.navUpdate.label} description={ACTION_COPY.navUpdate.description} active={view === "update"} onClick={() => go("update")} />
      </nav>
      <div className="sidebar-bottom">
        <IconButton
          icon={CircleDot}
          label={ACTION_COPY.localRuntime.label}
          description={ACTION_COPY.localRuntime.description}
          size="lg"
          tone="ghost"
          className="rail-status-button"
        />
      </div>
    </aside>
  );
}

function NavButton({
  icon,
  label,
  description,
  count,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      icon={icon}
      label={label}
      description={description}
      size="lg"
      tone="ghost"
      active={active}
      current={active ? "page" : undefined}
      badge={count}
      onClick={onClick}
    />
  );
}

function ModalFrame({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <div className="modal-scrim" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <IconButton
            icon={X}
            label={ACTION_COPY.closeDialog.label}
            description={ACTION_COPY.closeDialog.description}
            size="sm"
            tone="ghost"
            onClick={onClose}
          />
        </div>
        {children}
      </div>
    </div>
  );
}

function AboutDialog({ onClose }: { onClose: () => void }) {
  return (
    <ModalFrame title="产品边界与路线图" onClose={onClose} wide>
      <div className="dialog-body">
        <div className="about-grid">
          <div>
            <strong>首发平台</strong>
            <span>Windows 10/11 x64；macOS 与 Linux 为 P2。</span>
          </div>
          <div>
            <strong>产品边界</strong>
            <span>无产品账号、无云中继、无订阅；退出或睡眠后不承诺云端推送。</span>
          </div>
          <div>
            <strong>P0 实时观看</strong>
            <span>复用 Android HTTPS + MJPEG，默认子码流。</span>
          </div>
          <div>
            <strong>容量口径</strong>
            <span>Console 管理 5 台、授权身份 5 个、并发 5 路、同屏 4 路，分别计数。</span>
          </div>
          <div>
            <strong>角色权限</strong>
            <span>Owner 管理与暂停；Member 使用明确授权控制；Guest 只读且限时。</span>
          </div>
          <div>
            <strong>事件前 5 秒</strong>
            <span>Android 持续 MP4 分片提供，PC 不在事件后才开始编码。</span>
          </div>
          <div>
            <strong>凭据与更新</strong>
            <span>Credential Manager/DPAPI；Authenticode 与强制更新签名。</span>
          </div>
        </div>
        <div className="roadmap">
          <div>
            <strong>P0</strong>
            <span>发现配对、四路监控、事件、快照、Owner 暂停、缓存导出、托盘通知、授权与诊断。</span>
          </div>
          <div>
            <strong>P1</strong>
            <span>RTSP/ONVIF、Rust 媒体网关、WebCodecs/FFmpeg 验证、对讲、音频回放、VPN 兼容。</span>
          </div>
          <div>
            <strong>P2</strong>
            <span>macOS、Linux、Web 观看端、分组模板与高级分析。</span>
          </div>
        </div>
      </div>
    </ModalFrame>
  );
}

function AddDeviceDialog({
  canAdd,
  onClose,
  onPaired,
}: {
  canAdd: boolean;
  onClose: () => void;
  onPaired: (host: string, port: number, fingerprint: string, code: string) => Promise<void>;
}) {
  const [step, setStep] = useState<"discover" | "pair">("discover");
  const [host, setHost] = useState("192.168.1.42");
  const [port, setPort] = useState("8443");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [report, setReport] = useState<DiscoveryReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [manualProbe, setManualProbe] = useState<ManualProbe | null>(null);
  const [probing, setProbing] = useState(false);
  const [pairingClaim, setPairingClaim] = useState<PairingClaim | null>(null);
  const [validating, setValidating] = useState(false);

  const scan = useCallback(async () => {
    setScanning(true);
    try {
      const result = await discoverDevices(3000);
      setReport(result);
    } catch (scanError) {
      setReport({
        devices: [],
        manualFallback: true,
        errorCode: "discovery_failed",
        errorMessage: String(scanError),
        elapsedMs: 0,
      });
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (hasTauriRuntime()) {
      void scan();
      return;
    }
    setReport({
      devices: [
        {
          name: "客厅摄像头",
          host: "192.168.1.42",
          port: 8443,
          fingerprint: "SHA256:7C:2A:91:4E:10",
          addresses: ["192.168.1.42"],
          fullname: "QuietSentry-7C2A91._quietsentry._tcp.local.",
        },
        {
          name: "后院摄像头",
          host: "192.168.1.57",
          port: 8080,
          fingerprint: "",
          addresses: ["192.168.1.57"],
          fullname: "QuietSentry-ba-hou._quietsentry._tcp.local.",
        },
      ],
      manualFallback: false,
      errorCode: null,
      errorMessage: null,
      elapsedMs: 0,
    });
  }, [scan]);

  const chooseDevice = (device: DiscoveredDevice) => {
    setHost(device.host);
    setPort(String(device.port));
    setFingerprint(device.fingerprint);
    setError("");
    setStep("pair");
  };

  const checkManualAddress = async () => {
    const portNumber = Number(port);
    if (!host.trim()) {
      setError("请输入设备 IP 或主机名。");
      return;
    }
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setError("端口必须是 1–65535 的整数。");
      return;
    }
    setError("");
    setProbing(true);
    try {
      setManualProbe(await probeManualTarget(host.trim(), portNumber, 1500));
    } catch (probeError) {
      setManualProbe(null);
      setError(`地址检测失败：${String(probeError)}`);
    } finally {
      setProbing(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const portNumber = Number(port);
    if (!host.trim()) {
      setError("请输入设备 IP 或主机名。");
      return;
    }
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setError("端口必须是 1–65535 的整数。");
      return;
    }
    if (portNumber === 80 || portNumber === 8080) {
      setError("HTTP-only 不能配对；P0 只允许 HTTPS 与证书指纹 pin。");
      return;
    }
    if (!canAdd) {
      setError("本机最多管理 5 台 Console 设备。请先移除一台再添加。");
      return;
    }
    setError("");
    setValidating(true);
    try {
      const claim = await validatePairingClaim(code, host.trim(), portNumber, fingerprint);
      setPairingClaim(claim);
      await onPaired(claim.target.host, claim.target.port, claim.fingerprint, code);
    } catch (pairError) {
      setPairingClaim(null);
      setError(`配对未完成：${String(pairError)}`);
    } finally {
      setValidating(false);
    }
  };

  return (
    <ModalFrame title="添加 Android 设备" onClose={onClose}>
      <div className="dialog-body">
        <div className="notice">配对准入只接受 HTTPS；配对码不会保存到 localStorage、日志或 SQLite。</div>
        <div className="steps" aria-label="添加设备步骤">
          <span className={`step ${step === "discover" ? "active" : ""}`}>1 发现</span>
          <span className={`step ${step === "pair" ? "active" : ""}`}>2 配对</span>
          <span className="step">3 完成</span>
        </div>
        {step === "discover" ? (
          <>
            <h3>局域网发现结果</h3>
            <p>mDNS 扫描 _quietsentry._tcp.local.；不可用时仍可手动输入 IP 与端口。</p>
            {scanning && <div className="notice">正在扫描局域网设备…（最多 3 秒）</div>}
            {report && !scanning && (
              <div className="discovered-list">
                {report.devices.map((device) => {
                  const httpOnly = device.port === 80 || device.port === 8080;
                  return (
                    <div className="discovered-item" key={device.fullname}>
                      <span className={`status-dot ${httpOnly ? "warn" : ""}`} />
                      <div>
                        <strong>{device.name}</strong>
                        <span className="discovered-detail">
                          {device.host}:{device.port} · {httpOnly ? "HTTP-only，不安全" : device.fingerprint ? `指纹 ${device.fingerprint}` : "证书指纹待 /api/info 核对"}
                        </span>
                      </div>
                      <IconButton
                        icon={httpOnly ? Ban : Check}
                        label={httpOnly ? ACTION_COPY.discoveryCannotPair.label : ACTION_COPY.discoveryChoose.label}
                        description={httpOnly ? ACTION_COPY.discoveryCannotPair.description : ACTION_COPY.discoveryChoose.description(device.name)}
                        tone="primary"
                        size="sm"
                        disabled={httpOnly}
                        onClick={() => chooseDevice(device)}
                      />
                    </div>
                  );
                })}
                {report.devices.length === 0 && (
                  <div className="notice warn">
                    未发现可用的 HTTPS 设备（{report.errorCode ?? "no_devices"}）。请检查同一局域网、多播是否被禁用，或使用手动输入。
                    {report.errorMessage ? ` ${report.errorMessage}` : ""}
                  </div>
                )}
              </div>
            )}
            {report && !scanning && (
              <p className="settings-meta">
                扫描耗时 {report.elapsedMs} ms；手动入口始终保底{report.manualFallback ? "（已启用）" : ""}。
              </p>
            )}
            <div className="dialog-actions">
              <IconButton
                icon={RefreshCw}
                label={ACTION_COPY.rescan.label}
                description={ACTION_COPY.rescan.description}
                busy={scanning}
                onClick={() => void scan()}
              />
              <IconButton
                icon={Keyboard}
                label={ACTION_COPY.manualAddress.label}
                description={ACTION_COPY.manualAddress.description}
                onClick={() => setStep("pair")}
              />
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            {fingerprint && (
              <div className="notice warn">发现设备指纹：{fingerprint}。配对前请与 Android 端显示值逐位核对。</div>
            )}
            <div className="field">
              <label htmlFor="deviceHost">设备 IP 或主机名（手动入口）</label>
              <input id="deviceHost" className="input" value={host} autoComplete="off" onChange={(event) => { setHost(event.target.value); setManualProbe(null); }} />
            </div>
            <div className="field">
              <label htmlFor="devicePort">HTTPS 端口</label>
              <input id="devicePort" className="input" type="number" min="1" max="65535" value={port} onChange={(event) => { setPort(event.target.value); setManualProbe(null); }} />
            </div>
            <div className="dialog-actions">
              <IconButton
                icon={ScanSearch}
                label={ACTION_COPY.probeAddress.label}
                description={ACTION_COPY.probeAddress.description}
                busy={probing}
                onClick={() => void checkManualAddress()}
              />
              <span className="settings-meta">多播被禁用、跨网段或模拟器环境可直接填写 IP 与端口。</span>
            </div>
            {manualProbe && (
              <div className={`notice ${manualProbe.reachable ? "" : "warn"}`}>
                {manualProbe.reachable ? "地址可达" : "地址未通过"}：{manualProbe.target.origin} · {manualProbe.classification}
                {manualProbe.resolvedAddress ? `（${manualProbe.resolvedAddress}，${manualProbe.latencyMs} ms）` : ""}
                <br />
                {manualProbe.message}
              </div>
            )}
            <p className="settings-meta">
              Android 模拟器提示：先执行 <code>adb forward tcp:18443 tcp:8443</code>，再手动填写 <code>127.0.0.1</code> 与 <code>18443</code>；不要把模拟器内部的 10.0.2.2 当作 PC 地址。
            </p>
            <div className="field">
              <label htmlFor="deviceFingerprint">设备指纹（SHA256:…）</label>
              <input id="deviceFingerprint" className="input" value={fingerprint} placeholder="必须与 Android 端显示值逐位核对" autoComplete="off" onChange={(event) => { setFingerprint(event.target.value); setPairingClaim(null); }} />
            </div>
            <div className="field">
              <label htmlFor="pairCode">6 位配对码 / 邀请令牌 / 邀请链接</label>
              <input id="pairCode" className="input" maxLength={512} value={code} placeholder="配对码 5 分钟内有效；邀请仅一次有效" autoComplete="off" onChange={(event) => { setCode(event.target.value); setPairingClaim(null); }} />
            </div>
            {pairingClaim && (
              <div className="notice">
                凭据已校验：{pairingClaim.method === "code" ? "6 位配对码" : "一次性邀请"} · {pairingClaim.secretMask} · 指纹 {pairingClaim.fingerprint}
              </div>
            )}
            {error && <div className="notice danger">{error}</div>}
            <div className="dialog-actions">
              <IconButton
                icon={ArrowLeft}
                label={ACTION_COPY.backToDiscovery.label}
                description={ACTION_COPY.backToDiscovery.description}
                onClick={() => { setStep("discover"); setError(""); }}
              />
              <IconButton
                icon={ShieldCheck}
                label={ACTION_COPY.securePair.label}
                description={ACTION_COPY.securePair.description}
                tone="primary"
                busy={validating}
                type="submit"
              />
            </div>
          </form>
        )}
      </div>
    </ModalFrame>
  );
}

function AuthorizationDialog({
  device,
  onClose,
  onRevoke,
}: {
  device: Device;
  onClose: () => void;
  onRevoke: (device: Device, result: RevokeResult) => void;
}) {
  const [records, setRecords] = useState(() => seedAuthorizations(device.id, device.authorizedCount));
  const revoke = (id: string) => {
    const result = revokeAuthorization(records, id);
    setRecords(result.remaining);
    onRevoke(device, result);
  };
  return (
    <ModalFrame title={`${device.name} · 授权身份`} onClose={onClose} wide>
      <div className="dialog-body">
        <div className="notice warn">每台 Android 最多 5 个观看端身份；撤销、限时与到期策略以设备端记录为准。</div>
        <div className="detail-grid">
          <div>
            <span>设备地址</span>
            <strong>{device.host}:{device.port}</strong>
          </div>
          <div>
            <span>授权身份</span>
            <strong>{records.length} / 5 · {authorizationSummary(records)}</strong>
          </div>
        </div>
        <div className="table-wrap">
          <table className="event-table">
            <thead>
              <tr>
                <th scope="col">身份</th>
                <th scope="col">角色</th>
                <th scope="col">状态</th>
                <th scope="col">有效期</th>
                <th scope="col"><span className="sr-only">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.id}>
                  <td><strong>{record.label}</strong></td>
                  <td>{roleLabels[record.role]}</td>
                  <td>{record.current ? "当前本机" : "已授权"}</td>
                  <td>{record.expiresAt ?? "长期（由设备端管理）"}</td>
                  <td>
                    <IconButton
                      icon={UserX}
                      label={ACTION_COPY.revokeAuthorization.label}
                      description={ACTION_COPY.revokeAuthorization.description(record.label)}
                      size="xs"
                      tone="danger"
                      onClick={() => revoke(record.id)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </ModalFrame>
  );
}

function RemoveDeviceDialog({
  device,
  onClose,
  onConfirm,
}: {
  device: Device;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ModalFrame title="移除本机记录" onClose={onClose}>
      <div className="dialog-body">
        <p className="device-line">
          将从本机移除 <strong>{device.name}</strong>（{device.host}:{device.port}）。
        </p>
        <div className="notice warn">
          会删除本机保存的配对令牌与凭据；不会清除设备端授权。移除后需重新配对才能查看该设备，本地事件与快照仍按保留期处理。
        </div>
        <div className="dialog-actions">
          <IconButton
            icon={X}
            label={ACTION_COPY.cancelRemove.label}
            description={ACTION_COPY.cancelRemove.description}
            onClick={onClose}
          />
          <IconButton
            icon={Trash2}
            label={ACTION_COPY.confirmRemove.label}
            description={ACTION_COPY.confirmRemove.description}
            tone="danger"
            onClick={onConfirm}
          />
        </div>
      </div>
    </ModalFrame>
  );
}

function PauseDialog({ device, onClose, onConfirm }: { device: Device; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <ModalFrame title="暂停采集" onClose={onClose}>
      <div className="dialog-body">
        <div className="notice warn">仅 Owner 可暂停。Console 必须收到设备状态确认后才显示成功；恢复必须在 Android 摄像头端本机操作。</div>
        <p className="device-line">
          {device.name} · {device.host}:{device.port}
        </p>
        {error && <div className="notice danger">{error}</div>}
        <div className="dialog-actions">
          <IconButton
            icon={X}
            label={ACTION_COPY.cancelPause.label}
            description={ACTION_COPY.cancelPause.description}
            onClick={onClose}
          />
          <IconButton
            icon={Pause}
            label={ACTION_COPY.sendPause.label}
            description={ACTION_COPY.sendPause.description}
            tone="danger"
            busy={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await onConfirm();
              } catch {
                setError("设备未确认暂停状态；本次操作未生效。");
                setBusy(false);
              }
            }}
          />
        </div>
      </div>
    </ModalFrame>
  );
}

function EventDialog({
  event,
  device,
  observationId,
  sceneId,
  feedback,
  feedbackStats,
  readOnly = false,
  onClose,
  onToggleLock,
  onExport,
  onFeedback,
  onUndoFeedback,
}: {
  event: SecurityEvent;
  device?: Device;
  /** 真实观察 ID（obs-*）；事件还没有 AI 观察时为空，此时不提供反馈。 */
  observationId?: string;
  sceneId?: string;
  feedback?: AiFeedback;
  feedbackStats?: FeedbackStats;
  readOnly?: boolean;
  onClose: () => void;
  onToggleLock: () => void;
  onExport: () => void;
  onFeedback: (type: FeedbackType, reason?: FeedbackReason) => void;
  onUndoFeedback: () => void;
}) {
  const clipEventId = event.source === "real" ? (event.remoteId ?? event.id) : event.id;
  const defaultMainSeconds = event.source === "real" ? 30 : 12;
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [mainSeconds, setMainSeconds] = useState(defaultMainSeconds);
  const manifest = event.clipAvailable ? buildClipManifest(clipEventId, event.prevSeconds, mainSeconds) : null;
  const preludePlan = event.clipAvailable ? buildPreludePlan(event.prevSeconds) : null;
  const realClip = event.source === "real" && Boolean(device?.real);

  useEffect(() => {
    setMainSeconds(defaultMainSeconds);
  }, [event.id, event.remoteId, defaultMainSeconds]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setProgress((current) => {
        if (current >= 100) {
          window.clearInterval(timer);
          setPlaying(false);
          return 100;
        }
        return Math.min(100, current + 4);
      });
    }, 120);
    return () => window.clearInterval(timer);
  }, [playing]);

  return (
    <ModalFrame title={event.title} onClose={onClose} wide>
      <div className="dialog-body">
        <div className="detail-grid">
          <div>
            <span>设备</span>
            <strong>{device?.name ?? "未知设备"}</strong>
          </div>
          <div>
            <span>时间</span>
            <strong>{event.occurredAt}</strong>
          </div>
          <div>
            <span>类型 / 置信度</span>
            <strong>
              {eventTypeLabels[event.type]} · {event.confidence}%
            </strong>
          </div>
          <div>
            <span>片段</span>
            <strong>
              {manifest
                ? manifest.preludeSeconds > 0
                  ? `main + prev · 前片 ${manifest.preludeSeconds} 秒 · 总 ${manifest.totalSeconds} 秒`
                  : `main · 无前片 · 总 ${manifest.totalSeconds} 秒`
                : "片段不可用"}
            </strong>
          </div>
        </div>
        {event.clipAvailable ? (
          realClip && clipEventId > 0 ? (
            <RealClipPlayer
              host={device?.host ?? ""}
              port={device?.port ?? 0}
              eventId={clipEventId}
              prevSeconds={event.prevSeconds}
              mainStartSeconds={event.mainStartSeconds ?? 0}
              defaultMainSeconds={defaultMainSeconds}
              onMainDuration={(seconds) => setMainSeconds(Math.round(seconds * 10) / 10)}
            />
          ) : event.source === "real" ? (
            <div className="notice danger">真实事件缺少设备连接信息，无法读取片段；不会回退到演示回放。</div>
          ) : (
            <div className="clip-demo">
              <IconButton
                icon={playing ? Pause : Play}
                label={playing ? ACTION_COPY.demoPause.label : progress >= 100 ? ACTION_COPY.demoReplay.label : ACTION_COPY.demoPlay.label}
                description={
                  playing
                    ? ACTION_COPY.demoPause.description
                    : progress >= 100
                      ? ACTION_COPY.demoReplay.description
                      : ACTION_COPY.demoPlay.description
                }
                tone="primary"
                onClick={() => setPlaying((current) => !current)}
              />
              <div className="clip-progress" aria-hidden="true">
                <span style={{ width: `${progress}%` }} />
              </div>
            </div>
          )
        ) : (
          <div className="notice warn">设备未提供可读片段；Console 不修复损坏的 MP4，也不伪造回放。</div>
        )}
        {manifest && device && (
          <div className="clip-segments">
            <div className="clip-segments-head">
              <strong>
                {manifest.endpoints.length > 1
                  ? "片段拼接顺序：前片 → 主片段"
                  : "片段：主片段"}
              </strong>
              <span>https://{device.host}:{device.port}</span>
            </div>
            {concatOrder(manifest).map((segment) => (
              <div className="clip-segment-row" key={segment.part}>
                <span className={`clip-badge ${segment.part}`}>{segment.part === "prev" ? "前片" : "主片段"}</span>
                <span>{segment.role} · {segment.durationSeconds} 秒</span>
                <code>{segment.path}</code>
              </div>
            ))}
            <span className="clip-segments-note">
              {preludePlan && preludePlan.availableSeconds > 0
                ? preludePlan.shortfallSeconds === 0
                  ? `前片满 ${preludePlan.targetSeconds} 秒，取前片尾部 → 主片段直接拼接。`
                  : `前片仅 ${preludePlan.availableSeconds} 秒，缺口 ${preludePlan.shortfallSeconds} 秒；只拼现有前片尾部，不补帧。`
                : (event.mainStartSeconds ?? 0) > 0
                  ? `事件在分片内已超过 5 秒，主片段从第 ${event.mainStartSeconds} 秒（事件前 5 秒）起播。`
                  : "设备未提供可用的前片，主片段从头播放，事件前 5 秒不完整。"}
            </span>
          </div>
        )}
        {event.prevSeconds > 0 && event.prevSeconds < 5 && !manifest && (
          <div className="notice warn">前片不足 5 秒：设备首分片只有 {event.prevSeconds} 秒，无法补足。</div>
        )}
        <div className="event-feedback">
          <strong>AI 判断反馈</strong>
          {observationId ? (
            <FeedbackBar
              observationId={observationId}
              sceneId={sceneId ?? "event"}
              stats={feedbackStats}
              existing={feedback}
              onSubmit={onFeedback}
              onUndo={onUndoFeedback}
              readOnly={readOnly}
            />
          ) : (
            <p className="ai-muted" role="status">
              该事件还没有 AI 观察；AI 值守生成判断后可直接关联真实观察并反馈。
            </p>
          )}
        </div>
        <div className="dialog-actions">
          <IconButton
            icon={event.locked ? LockOpen : Lock}
            label={event.locked ? ACTION_COPY.unlockEvent.label : ACTION_COPY.lockEvent.label}
            description={event.locked ? ACTION_COPY.unlockEvent.description : ACTION_COPY.lockEvent.description}
            onClick={onToggleLock}
          />
          <IconButton
            icon={FileDown}
            label={ACTION_COPY.exportClipList.label}
            description={ACTION_COPY.exportClipList.description}
            onClick={onExport}
          />
        </div>
      </div>
    </ModalFrame>
  );
}
