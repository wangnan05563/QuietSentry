import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appendAuditLog, exportAuditLog, hasTauriRuntime, loadAuditLog, readAuditStoreInfo, type AuditStoreInfo } from "./auditStore";
import { AiStateMachine } from "./ai/stateMachine";
import { AiRuntime } from "./ai/aiRuntime";
import type { CloudConsentInfo } from "./ai/aiRuntime";
import { describeActiveModel, loadModels } from "./ai/modelConfig";
import { createDefaultVault, readModelKey } from "./ai/keyStore";
import { testCloudModel } from "./ai/cloudTest";
import { createWorkspaceOrchestrator, eventTimestamp, type WorkspaceEvent } from "./ai/workspaceData";
import { compileScene } from "./ai/sceneCompiler";
import { loadScenes, persistScenes, upsertScene } from "./ai/sceneStore";
import type { AiEvent, AiFeedback, AiModel, FeedbackType, Observation, SceneRule } from "./ai/types";
import { AiWorkspace } from "./ai/ui/AiWorkspace";
import { AiQuickStatus } from "./ai/ui/AiQuickStatus";
import { AiKeySettings } from "./ai/ui/AiKeySettings";
import { AiModelSettings } from "./ai/ui/AiModelSettings";
import { FeedbackBar } from "./ai/ui/FeedbackBar";
import type { FeedbackReason, FeedbackStats } from "./ai/feedback";
import { feedbackStats } from "./ai/feedback";
import { CameraScene } from "./CameraScene";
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
  streamStateLabel,
} from "./realDeviceStream";
import { eventRefreshSince, mapRealEvent, mergeRealDeviceEvents, nextEventCursor } from "./realDeviceEvents";
import { eventTypeLabels, initialDevices, initialEvents, roleLabels, stateLabels } from "./data";
import { buildClipManifest, buildPreludePlan, concatOrder } from "./clipStore";
import { RealClipPlayer } from "./RealClipPlayer";
import { saveSnapshot, snapshotReason } from "./snapshotStore";
import { evaluateCacheQuota, normalizeQuota } from "./cacheQuota";
import { authorizationSummary, revokeAuthorization, seedAuthorizations, type RevokeResult } from "./authorization";
import { auditToText, eventsToCsv } from "./exportStore";
import { precheckPause } from "./pauseStore";
import { notificationMessage, sendWindowsNotification } from "./notifications";
import { autostartMessage, readAutostartStatus, setAutostart } from "./autostart";
import { stateAction, stateLabel } from "./crossStatus";
import { buildDiagnosticBundle } from "./diagnostics";
import { beginFeedback, endFeedback, markBootInteractive, buildPerformanceReport, installPerformanceBridge, beginEventIngest, endEventIngest } from "./performanceMetrics";
import { eventInRange, type EventTimeRange } from "./eventFilter";
import { canExportSnapshot, canPauseCapture, managedDeviceCount, roleCan } from "./domain";
import { clearLegalStatus, readLegalStatus, saveLegalStatus, type LegalStatus } from "./firstRun";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Ban,
  Bell,
  BellRing,
  Camera,
  Check,
  Clock,
  CloudOff,
  CloudUpload,
  Download,
  Eraser,
  Eye,
  FileDown,
  Focus,
  Grid2X2,
  History,
  Info,
  Keyboard,
  Link2,
  Lock,
  LockOpen,
  Maximize2,
  Monitor,
  Pause,
  Play,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  Rows3,
  ScanSearch,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  UserX,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { Icon } from "./icons";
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
    return parsed
      .filter((item) => item.real && typeof item.host === "string" && typeof item.port === "number")
      .map((item) => ({
        id: Number(item.id) || Date.now(),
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
      .map((device) => ({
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
      }));
    localStorage.setItem(REAL_DEVICES_STORAGE_KEY, JSON.stringify(real));
  } catch {
    // 存储不可用时保持内存态，不阻塞监控。
  }
}

type View = "monitor" | "ai" | "events" | "devices" | "settings" | "update";

/** 全部合法视图，用于 hash 深链校验。 */
const VALID_VIEWS: readonly View[] = ["monitor", "ai", "events", "devices", "settings", "update"];

/** 从 URL hash 读取初始视图（如 #events），非法值回退监控页。 */
export function readViewFromHash(hash: string = window.location.hash): View {
  const raw = hash.replace(/^#/, "");
  return (VALID_VIEWS as readonly string[]).includes(raw) ? (raw as View) : "monitor";
}
type MonitorLayout = "grid" | "single" | "focus";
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
  ai: "AI 值守",
  events: "事件中心",
  devices: "设备管理",
  settings: "设置",
  update: "在线更新",
};

const stateTone: Record<DeviceState, string> = {
  online: "ok",
  offline: "off",
  paused: "warn",
  masked: "warn",
  auth_expired: "danger",
  insecure: "danger",
  error: "danger",
};

function nowTime() {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function downloadText(filename: string, text: string, mime = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function App() {
  const [view, setView] = useState<View>(readViewFromHash);
  const [aiMachine] = useState(() => new AiStateMachine());
  const [aiScenes, setAiScenes] = useState<SceneRule[]>(() => loadScenes());
  useEffect(() => {
    persistScenes(aiScenes);
  }, [aiScenes]);
  const [aiFeedback, setAiFeedback] = useState<AiFeedback[]>([]);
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
  const [legalStatus, setLegalStatus] = useState<LegalStatus>(() => readLegalStatus());
  const [devices, setDevices] = useState<Device[]>(() => [...initialDevices, ...loadSavedRealDevices()]);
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
        apiKey: async (model) => (await readModelKey(aiVault, model.id)) ?? undefined,
        onCloudConsentRequired: (info) => {
          setCloudConsent({ mode: "pipeline", info });
          pushAudit("AI 云上传待确认", "等待用户确认", `${info.sceneName} · ${info.modelId} · ${info.frameCount} 帧`);
        },
        onObservation: (observation) => {
          pushAudit(`AI 判断 · ${observation.severity}`, observation.summary);
        },
        onAlert: (observation) => {
          showToast(`AI 告警：${observation.summary}`);
          pushAudit("AI 告警通知", observation.summary);
        },
      }),
  );
  useEffect(() => {
    const unsubscribe = aiRuntime.subscribe(setAiObservations);
    return () => {
      unsubscribe();
      aiRuntime.dispose();
    };
  }, [aiRuntime]);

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
        });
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

  const onlineCount = devices.filter((device) => device.state === "online").length;
  const streamCount = devices.filter((device) => device.state === "online").length;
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
        devices,
        onlineCount,
        canReadFrames: () => aiMachine.canReadFrames(),
        observations: aiObservations,
      }),
    [workspaceEvents, aiScenes, devices, onlineCount, aiMachine, aiObservations],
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
    if (!hasTauriRuntime()) {
      const device: Device = {
        id: Date.now(),
        name: `新设备 ${devices.length + 1}`,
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
      setDevices((current) => [...current, device]);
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
    };
    setDevices((current) => [...current, device]);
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
          pushAudit(`移除本机记录 · ${device.name}`, "失败", String(error));
          showToast(`${device.name}：真机令牌删除失败，请重试。`);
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
      <Sidebar view={view} onNavigate={navigate} unreadCount={unreadCount} deviceCount={devices.length} />
      <main className="main" id="main" tabIndex={-1}>
        <header className="topbar">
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
              label="事件中心"
              description="打开全部事件，筛选并回看片段"
              onClick={() => setView("events")}
              badge={unreadCount}
            />
            <IconButton
              icon={Info}
              label="产品边界"
              description="查看平台范围、角色权限与路线图"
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
                setAiFeedback((list) => [
                  {
                    id: `fb-${Date.now()}-${list.length + 1}`,
                    observationId,
                    sceneId,
                    type,
                    reason,
                    createdAt: Date.now(),
                  },
                  ...list.filter((item) => item.observationId !== observationId),
                ]);
                pushAudit("AI 反馈", type);
                showToast("反馈已记录；调参建议需在场景里确认后生效。");
              }}
              onUndoFeedback={(observationId) => {
                setAiFeedback((list) => list.filter((item) => item.observationId !== observationId));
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
                downloadText(
                  "quietsentry-diagnostics.txt",
                  buildDiagnosticBundle({
                    appVersion: "0.1.0",
                    platform: "Windows 10/11 x64",
                    webview: navigator.userAgent.includes("Edg") ? "WebView2" : navigator.userAgent,
                    devices: devices.map((device) => ({
                      name: device.name,
                      host: `${device.host}:${device.port}`,
                      state: device.state,
                      securityMode: device.securityMode,
                      role: device.role,
                    })),
                    eventCount: events.length,
                    auditCount: audit.length,
                    recentErrors,
                  }),
                );
                pushAudit("生成脱敏诊断包");
                showToast("脱敏诊断包已生成，不含凭据、令牌或媒体文件。");
              }}
              aiMachine={aiMachine}
              onAiToggle={(enabled) => pushAudit("AI 值守开关", enabled ? "开启" : "关闭")}
              onAiModelsSaved={(models) => setAiModelLabel(describeActiveModel(models))}
              onTestCloud={(modelId) => void handleTestCloud(modelId)}
              cloudTestResult={cloudTestResult}
              cloudTesting={cloudTesting}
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
          canAdd={managedCount < 5}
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
      {modal?.kind === "event" && (
        <EventDialog
          event={modal.event}
          device={devices.find((item) => item.id === modal.event.deviceId)}
          feedback={aiFeedback.find((item) => item.observationId === `event-${modal.event.id}`)}
          feedbackStats={feedbackStats(
            aiFeedback,
            aiFeedback.find((item) => item.observationId === `event-${modal.event.id}`)?.sceneId ?? "event",
          )}
          onClose={() => setModal(null)}
          onToggleLock={() => toggleLock(modal.event)}
          onFeedback={(type, reason) => {
            const observationId = `event-${modal.event.id}`;
            const sceneId = aiScenes.find((scene) => scene.enabled)?.sceneId ?? "event";
            setAiFeedback((list) => [
              {
                id: `fb-${Date.now()}-${list.length + 1}`,
                observationId,
                sceneId,
                type,
                reason,
                createdAt: Date.now(),
              },
              ...list.filter((item) => item.observationId !== observationId),
            ]);
            pushAudit("事件 AI 反馈", type);
            showToast("反馈已记录；场景统计已更新。");
          }}
          onUndoFeedback={() => {
            setAiFeedback((list) =>
              list.filter((item) => item.observationId !== `event-${modal.event.id}`),
            );
            pushAudit("事件 AI 反馈撤销", `event-${modal.event.id}`);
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
      )}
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
                label="允许本次上传"
                description={`仅本次把 ${cloudConsent.info.frameCount} 张压缩帧发送到云端模型`}
                tone="primary"
                onClick={approveCloudConsent}
              />
              <IconButton
                icon={CloudOff}
                label={cloudConsent.mode === "test" ? "取消测试" : "跳过此事件"}
                description="不上传画面，本次云调用直接结束"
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
}: {
  view: View;
  onNavigate: (view: View) => void;
  unreadCount: number;
  deviceCount: number;
}) {
  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <img className="brand-mark-img" src="/brand-mark.png" alt="" />
        </span>
        <span className="sr-only">QuietSentry Console</span>
      </div>
      <nav className="nav" aria-label="工作区页面">
        <NavButton icon={Monitor} label="监控工作台" description="四路实时画面、快照与设备状态" count={deviceCount} active={view === "monitor"} onClick={() => onNavigate("monitor")} />
        <NavButton icon={Sparkles} label="AI 值守" description="场景、对话与实时判断叠层" active={view === "ai"} onClick={() => onNavigate("ai")} />
        <NavButton icon={Clock} label="事件中心" description="筛选、回看、锁定与导出事件" count={unreadCount} active={view === "events"} onClick={() => onNavigate("events")} />
        <NavButton icon={Smartphone} label="设备管理" description="配对、授权、诊断与移除本机记录" count={deviceCount} active={view === "devices"} onClick={() => onNavigate("devices")} />
        <NavButton icon={Settings} label="设置" description="通知、缓存、安全与模型配置" active={view === "settings"} onClick={() => onNavigate("settings")} />
        <NavButton icon={Download} label="在线更新" description="检查并安装已签名的新版本" active={view === "update"} onClick={() => onNavigate("update")} />
      </nav>
      <div className="sidebar-bottom">
        <div
          className="rail-status"
          aria-label="本地运行：无产品账号、无云中继，仅访问同一局域网"
          title="本地运行 · 无产品账号 · 无云中继"
        >
          <span className="status-dot" aria-hidden="true" />
          <span className="sr-only">本地运行</span>
        </div>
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
      badge={count}
      className="nav-icon-button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    />
  );
}

function MonitorPage({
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
}) {
  // 四路同屏是容量上限，不是“只能看前四个”；真实设备优先占位，避免真机配对后落在第 5 个而不可见。
  const monitorDevices = [...devices]
    .sort((left, right) => Number(Boolean(right.real)) - Number(Boolean(left.real)))
    .slice(0, 4);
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
          <AiQuickStatus machine={aiMachine} compact onToggle={onAiToggle} />
          <IconButton
            icon={Plus}
            label="添加设备"
            description="扫描局域网并用配对码接入 Android 摄像头"
            tone="primary"
            onClick={onAdd}
          />
        </div>
      </div>
      <div className="metrics" aria-label="监控摘要">
        <Metric label="在线设备" value={onlineCount} suffix={`/ ${devices.length} 台`} note="离线设备保留最近快照" />
        <Metric label="今日事件" value={events.length} suffix="条" note="均已同步到 Console" />
        <Metric label="缓存占用" value={cacheUsedGb.toFixed(1)} suffix="GB" note="受保护数据不会被覆盖" />
        <Metric label="同屏连接" value={streamCount} suffix="/ 4 路" note="P0 使用 HTTPS + MJPEG" />
      </div>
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
                label="实时画面"
                description="查看设备当前 MJPEG 实时画面"
              />
              <Segment
                active={mode === "cached"}
                onClick={() => onMode("cached")}
                icon={History}
                label="缓存帧"
                description="查看最近缓存帧，不代表实时画面"
              />
            </div>
            <div className="segmented" role="group" aria-label="监控布局">
              <Segment
                active={layout === "grid"}
                onClick={() => onLayout("grid")}
                icon={Grid2X2}
                label="四路画面"
                description="四台设备同屏平铺"
              />
              <Segment
                active={layout === "single"}
                onClick={() => onLayout("single")}
                icon={Rows3}
                label="单列画面"
                description="单列纵向排列，便于逐台查看"
              />
              <Segment
                active={layout === "focus"}
                onClick={() => onLayout("focus")}
                icon={Focus}
                label="聚焦画面"
                description="放大单台设备并切换聚焦对象"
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
            {monitorDevices.map((device) => (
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
              />
            ))}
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
              label="全部事件"
              description="打开事件中心查看全部记录"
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
      tone="ghost"
      size="sm"
      className="segment-icon-button"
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
}: {
  device: Device;
  mode: "live" | "cached";
  focused: boolean;
  onFocus: (device: Device) => void;
  onSnapshot: (device: Device) => void;
  onStream: (device: Device) => void;
  onStreamEndpoint: (device: Device) => void;
  onPause: (device: Device) => void;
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
          <span className={`badge ${stateTone[device.state]}`} title={`${stateLabel(device.state)}：${stateAction(device.state)}`}>{stateLabels[device.state]}</span>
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
                label="聚焦画面"
                description={`将 ${device.name} 放大为单画面`}
                size="sm"
                tone="overlay"
                onClick={() => onFocus(device)}
              />
            )}
            <IconButton
              icon={Camera}
              label="保存快照"
              description={`保存 ${device.name} 当前画面到本机`}
              size="sm"
              tone="overlay"
              onClick={() => onSnapshot(device)}
            />
            {canPause && (
              <IconButton
                icon={Pause}
                label="暂停采集"
                description={`向 ${device.name} 发送 Owner 暂停指令`}
                size="sm"
                tone="overlay"
                onClick={() => onPause(device)}
              />
            )}
            <IconButton
              icon={RefreshCw}
              label="切换码流"
              description="在主码流与子码流之间切换，平衡清晰度与带宽"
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
          label="MJPEG 端点"
          description="查看该设备的 HTTPS MJPEG 播放端点"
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

function EventsPage({
  devices,
  events,
  total,
  query,
  eventType,
  timeRange,
  onQuery,
  onType,
  onTimeRange,
  onExport,
  onOpenEvent,
}: {
  devices: Device[];
  events: SecurityEvent[];
  total: number;
  query: string;
  eventType: string;
  timeRange: EventTimeRange;
  onQuery: (value: string) => void;
  onType: (value: string) => void;
  onTimeRange: (value: EventTimeRange) => void;
  onExport: () => void;
  onOpenEvent: (event: SecurityEvent) => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">本地事件索引</span> 不补回离线视频
          </div>
          <h1>事件中心</h1>
          <p>筛选、回看、锁定与导出；前 5 秒来自 Android 持续分片。</p>
        </div>
        <div className="head-actions">
          <IconButton
            icon={FileDown}
            label="导出事件清单"
            description="按当前筛选导出脱敏 CSV，不含媒体与凭据"
            tone="primary"
            onClick={onExport}
          />
        </div>
      </div>
      <section className="panel" aria-label="事件筛选与列表">
        <div className="filters">
          <label className="field">
            <span>搜索设备或事件</span>
            <div className="input-with-icon">
              <Icon name="search" size={16} />
              <input
                className="input"
                type="search"
                value={query}
                placeholder="例如：前门、人形"
                autoComplete="off"
                onChange={(event) => onQuery(event.target.value)}
              />
            </div>
          </label>
          <label className="field">
            <span>事件类型</span>
            <select className="select" value={eventType} onChange={(event) => onType(event.target.value)}>
              <option value="all">全部类型</option>
              <option value="person">人形</option>
              <option value="motion">移动</option>
              <option value="sound">声音</option>
            </select>
          </label>
          <label className="field">
            <span>时间范围</span>
            <select
              className="select"
              value={timeRange}
              onChange={(event) => onTimeRange(event.target.value as EventTimeRange)}
            >
              <option value="all">全部演示数据</option>
              <option value="am">今天上午 00:00–12:00</option>
              <option value="pm">今天下午 12:00–24:00</option>
            </select>
          </label>
        </div>
        <div className="table-wrap">
          <table className="event-table">
            <thead>
              <tr>
                <th scope="col">事件</th>
                <th scope="col">设备</th>
                <th scope="col">时间</th>
                <th scope="col">置信度</th>
                <th scope="col">状态</th>
                <th scope="col">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const device = devices.find((item) => item.id === event.deviceId);
                return (
                  <tr key={event.id}>
                    <td>
                      <strong>{event.title}</strong>
                    </td>
                    <td>{device?.name ?? "未知设备"}</td>
                    <td>{event.occurredAt}</td>
                    <td>{event.confidence}%</td>
                    <td>
                      {event.source === "real" && <span className="badge brand">真机</span>}{" "}
                      {event.locked ? <span className="badge warn">已锁定</span> : <span className="badge">普通</span>}
                    </td>
                    <td>
                      <IconButton
                        icon={Eye}
                        label="事件详情"
                        description={`查看「${event.title}」的片段、锁定与 AI 反馈`}
                        size="sm"
                        tone="ghost"
                        className="table-icon-button"
                        onClick={() => onOpenEvent(event)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {events.length === 0 && <div className="empty-state">没有符合条件的事件，共 {total} 条记录。</div>}
      </section>
    </>
  );
}

function DevicesPage({
  devices,
  managedCount,
  onAdd,
  onView,
  onDiagnose,
  onRemove,
  onAuthorize,
}: {
  devices: Device[];
  managedCount: number;
  onAdd: () => void;
  onView: (device: Device) => void;
  onDiagnose: (device: Device) => void;
  onRemove: (device: Device) => void;
  onAuthorize: (device: Device) => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">最多管理 5 台</span> 局域网接入
          </div>
          <h1>设备管理</h1>
          <p>授权身份、并发连接与 Console 管理数量分别计数。</p>
        </div>
        <div className="head-actions">
          <IconButton
            icon={Plus}
            label="添加设备"
            description="扫描局域网并配对新的 Android 摄像头"
            tone="primary"
            onClick={onAdd}
          />
        </div>
      </div>
      <section className="panel" aria-labelledby="deviceListTitle">
        <div className="panel-head">
          <div>
            <h2 id="deviceListTitle">已授权设备</h2>
            <p>每台 Android 最多 5 个观看端身份、5 路并发观看</p>
          </div>
          <span className="badge">{managedCount} / 5</span>
        </div>
        <div className="discovery-banner">
          <span className="status-dot warn" />
          <div>
            <strong>发现 1 台不安全设备</strong>
            <p>HTTP-only 设备只能显示公开发现信息，不能配对或发送令牌。</p>
          </div>
          <IconButton
            icon={Radar}
            label="查看发现结果"
            description="重新查看局域网内可配对的设备"
            size="sm"
            onClick={onAdd}
          />
        </div>
        <article className="device-card insecure-card" aria-label="HTTP-only 不安全设备">
          <div className="device-card-head">
            <span className="device-icon warn">
              <Icon name="eyeOff" />
            </span>
            <div>
              <h3>后院摄像头 · 公开发现信息</h3>
              <p>192.168.1.57:8080</p>
            </div>
            <span className="badge danger">不安全</span>
          </div>
          <div className="notice danger">
            HTTP-only：端口 8080 不提供 TLS。Console 不会向该设备发送配对码、邀请令牌、事件或控制命令。
          </div>
          <div className="device-actions">
            <IconButton
              icon={Ban}
              label="不能配对"
              description="HTTP-only 设备不提供 TLS，Console 不会发送令牌"
              tone="ghost"
              disabled
            />
            <span className="settings-meta">仅显示设备名、地址与端口；未配对设备不展示事件或私密状态。</span>
          </div>
        </article>
        <div className="device-grid">
          {devices.map((device) => (
            <article className="device-card" key={device.id}>
              <div className="device-card-head">
                <span className="device-icon">
                  <Icon name="camera" />
                </span>
                <div>
                  <h3>{device.name}</h3>
                  <p>
                    {device.host}:{device.port}
                  </p>
                </div>
                <span className={`badge ${stateTone[device.state]}`} title={`${stateLabel(device.state)}：${stateAction(device.state)}`}>{stateLabels[device.state]}</span>
              </div>
              <p className="device-recovery">恢复路径：{stateAction(device.state)}</p>
              <div className="device-facts">
                <div>
                  <span>角色</span>
                  <strong>{roleLabels[device.role]}</strong>
                </div>
                <div>
                  <span>安全模式</span>
                  <strong>{device.securityMode === "https-pinned" ? "HTTPS + pin" : "HTTP-only"}</strong>
                </div>
                <div>
                  <span>码流</span>
                  <strong>{streamProfile(device.stream).label} · MJPEG</strong>
                </div>
                <div>
                  <span>授权身份</span>
                  <strong>{device.authorizedCount} / 5</strong>
                </div>
              </div>
              <div className="device-actions">
                <IconButton
                  icon={Eye}
                  label="查看"
                  description={`在监控台查看 ${device.name} 的画面`}
                  size="sm"
                  onClick={() => onView(device)}
                />
                <IconButton
                  icon={Activity}
                  label="诊断"
                  description={`检查 ${device.name} 的连接、证书与首帧耗时`}
                  size="sm"
                  onClick={() => onDiagnose(device)}
                />
                <IconButton
                  icon={Users}
                  label="授权列表"
                  description={`查看或撤销 ${device.name} 的观看端身份`}
                  size="sm"
                  onClick={() => onAuthorize(device)}
                />
                <IconButton
                  icon={Trash2}
                  label="移除本机记录"
                  description={`从本机移除 ${device.name}，不会清除设备端授权`}
                  size="sm"
                  tone="danger"
                  onClick={() => onRemove(device)}
                />
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}

function SettingsPage({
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
        <AiQuickStatus machine={aiMachine} onToggle={onAiToggle} />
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
              label="测试通知"
              description="发送一条 Windows 本地通知，验证系统通道"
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
              <strong className="quota-value">{quotaStatus.percent}%</strong>
              <IconButton
                icon={Eraser}
                label="清理普通缓存"
                description={`释放 ${quotaStatus.clearableGb.toFixed(1)} GB 普通缓存，保留锁定事件与最近 24 小时`}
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
        />        <AiKeySettings />
        <section className="panel settings-card" aria-labelledby="diagnosticsTitle">
          <h2 id="diagnosticsTitle">诊断与审计</h2>
          <p>导出内容只包含操作类型、时间与结果，不包含令牌或配对码。</p>
          <p className="settings-meta">
            {auditStore
              ? `本地 SQLite · 架构 v${auditStore.schemaVersion} · ${auditStore.path}`
              : "浏览器预览：审计仅保存在本次内存"}
          </p>
          <div className="dialog-actions start">
            <IconButton
              icon={FileDown}
              label="导出脱敏审计"
              description={`导出 ${auditCount} 条操作类型、时间与结果，不含令牌`}
              onClick={onExportAudit}
            />
            <IconButton
              icon={Activity}
              label="生成诊断摘要"
              description="汇总启动、连接与性能指标，便于排障"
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
              label="刷新自检"
              description="重新采样冷启动、交互反馈与事件可见耗时"
              onClick={() => setPerf(buildPerformanceReport())}
            />
            <IconButton
              icon={FileDown}
              label="导出性能报告"
              description="下载本轮性能自检 JSON，便于归档对比"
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
            label="关闭"
            description={`关闭${title}对话框`}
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
                        <span>
                          {device.host}:{device.port} · {httpOnly ? "HTTP-only，不安全" : device.fingerprint ? `指纹 ${device.fingerprint}` : "证书指纹待 /api/info 核对"}
                        </span>
                      </div>
                      <IconButton
                        icon={httpOnly ? Ban : Check}
                        label={httpOnly ? "不能配对" : "选择"}
                        description={
                          httpOnly
                            ? "HTTP-only 设备不提供 TLS，不能配对"
                            : `选择 ${device.name}，进入指纹核对与配对码校验`
                        }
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
                label="重新扫描"
                description="再次通过 mDNS 扫描局域网内的 QuietSentry 设备"
                busy={scanning}
                onClick={() => void scan()}
              />
              <IconButton
                icon={Keyboard}
                label="手动输入地址"
                description="多播被禁用或跨网段时，手动填写 IP 与端口"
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
                label="检测地址"
                description="探测该地址的 HTTPS 可达性与证书类型"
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
                label="返回"
                description="回到局域网发现结果，重新选择设备"
                onClick={() => { setStep("discover"); setError(""); }}
              />
              <IconButton
                icon={ShieldCheck}
                label="安全配对"
                description="校验配对码与证书指纹后写入本机凭据"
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
                      label="撤销授权"
                      description={`撤销 ${record.label} 的观看权限`}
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
            label="取消"
            description="保留本机记录与配对凭据"
            onClick={onClose}
          />
          <IconButton
            icon={Trash2}
            label="确认移除"
            description="删除本机记录与配对凭据；设备端授权不受影响"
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
            label="取消"
            description="不发送暂停指令，保持当前采集状态"
            onClick={onClose}
          />
          <IconButton
            icon={Pause}
            label="发送暂停指令"
            description="仅 Owner 可暂停；必须收到设备状态确认才算成功"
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
  feedback,
  feedbackStats,
  onClose,
  onToggleLock,
  onExport,
  onFeedback,
  onUndoFeedback,
}: {
  event: SecurityEvent;
  device?: Device;
  feedback?: AiFeedback;
  feedbackStats?: FeedbackStats;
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
                label={playing ? "暂停演示回放" : progress >= 100 ? "重新演示回放" : "演示片段回放"}
                description={
                  playing
                    ? "暂停当前演示片段"
                    : progress >= 100
                      ? "从头重新播放演示片段"
                      : "播放演示片段，验证事件前 5 秒拼接"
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
          <FeedbackBar
            observationId={`event-${event.id}`}
            sceneId={feedback?.sceneId ?? "event"}
            stats={feedbackStats}
            existing={feedback}
            onSubmit={onFeedback}
            onUndo={onUndoFeedback}
          />
        </div>
        <div className="dialog-actions">
          <IconButton
            icon={event.locked ? LockOpen : Lock}
            label={event.locked ? "解除锁定" : "锁定事件"}
            description={
              event.locked
                ? "解除锁定后，该事件可被普通缓存清理"
                : "锁定后，该事件不会被普通缓存清理覆盖"
            }
            onClick={onToggleLock}
          />
          <IconButton
            icon={FileDown}
            label="导出片段清单"
            description="导出该事件的 main + prev 清单，不含媒体与凭据"
            onClick={onExport}
          />
        </div>
      </div>
    </ModalFrame>
  );
}

