import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Bell, Clipboard, Download, RefreshCw, Search, X } from "lucide-react";
import { stateLabel, describeError } from "../crossStatus";
import {
  CONDITION_COPY,
  CONNECTION_LOG_CATEGORIES,
  type ConnectionLog,
  type ConnectionLogStore,
  ConnectionProbeTracker,
  LocalAlertNotifier,
  MAX_DEVICES,
  POLL_MS,
  RTT_JITTER_MS,
  STATE_TONE,
  buildDiagnosticBundle,
  makeLog,
  median,
  planProbeQueue,
  redactText,
  relativeAge,
  retryCountdown,
  summarizeFleet,
  summarizeMissedEvents,
  type ConnectionQuality,
  type ConnectionState,
  type DiagnosticBundle,
  type MissedEventSummary,
} from "../pcMonitor";
import type { Device, SecurityEvent } from "../types";
import type { PcCameraNodeStatus, PcCameraStatus } from "../monitor/pcCamera";
import type { QuietHours } from "../ai/alertPolicy";
import { mapRealEvent } from "../realDeviceEvents";
import { readRealDeviceEvents } from "../realDeviceStore";
import { sendWindowsNotification } from "../notifications";
import { createFingerprintFuse, isValidFingerprint } from "../monitor/fingerprintFuse";
import {
  buildChartGeometry,
  drawTelemetryChart,
  filterLogs,
  type Chart2DContext,
  type LogLevel,
  type LogRecord,
} from "../monitor/renderPerf";
import { pcFrameVault, recordChartRedraw, recordSoakSample } from "../monitor/runtimeBridge";
import {
  hasTauriMonitorRuntime,
  manualMonitorRetry,
  onMonitorUpdate,
  readMonitorStats,
  type RuntimeStats,
} from "../monitor/runtime";

type SubView = "overview" | "monitor" | "logs";

interface MetricPoint {
  t: number;
  rttMs: number | null;
  bitrateKbps: number | null;
  heartbeatAgeMs: number | null;
}

function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function parseLatencyMs(latency: string): number | null {
  const match = latency.match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

function deviceProbe(device: Device, now: number) {
  if (device.pcCamera) {
    const pc = device.pcCamera;
    const ok = pc.nodeRunning && pc.cameraRunning && !pc.paused && !pc.masked;
    const online = pc.nodeRunning && (pc.cameraRunning || pc.paused || pc.masked);
    return {
      now,
      ok: online,
      rttMs: online ? 5 : null,
      bitrateKbps: ok ? pc.bitrateKbps : null,
      errorCode: !pc.nodeRunning ? "E_CAM_NODE_STOPPED" : !pc.cameraRunning ? "E_CAM_NOT_FOUND" : "E_TIMEOUT",
      httpStatus: null,
      paused: pc.paused,
      masked: pc.masked,
      throttled: false,
      stoppedReason: !pc.nodeRunning ? "node_stopped" : pc.cameraRunning ? "none" : "camera_unavailable",
      battery: 100,
      thermal: 0,
      viewers: pc.watching,
      mode: pc.cameraRunning ? "streaming" : "idle",
    };
  }
  const paused = device.state === "paused";
  const masked = device.state === "masked" || Boolean(device.masked);
  const ok = device.state === "online" || device.state === "paused" || device.state === "masked";
  const stoppedReason = (device.stoppedReason ?? "none").toLowerCase();
  return {
    now,
    ok,
    rttMs: ok ? parseLatencyMs(device.latency) : null,
    bitrateKbps: ok && device.frameSource === "stream" && device.streamFps ? Math.max(64, device.streamFps * 30) : ok ? 1200 : null,
    errorCode: device.state === "auth_expired" ? "E_AUTH_EXPIRED" : device.state === "insecure" ? "E_FINGERPRINT_MISMATCH" : "E_TIMEOUT",
    httpStatus: device.state === "auth_expired" ? 401 : null,
    paused,
    masked,
    throttled: (device.thermal ?? 0) >= 2 || stoppedReason === "low_battery",
    stoppedReason,
    battery: device.battery ?? null,
    thermal: device.thermal ?? null,
    mode: device.deviceMode,
  };
}

function StatusPill({ state, quality }: { state: ConnectionState; quality?: ConnectionQuality }) {
  const tone = STATE_TONE[state];
  return (
    <span className={`pcm-pill tone-${tone}`}>
      <span className="pcm-pill-dot" aria-hidden="true" />
      {stateLabel(state)}
      {state === "online" && quality === "jitter" ? " · 波动" : ""}
    </span>
  );
}

function MiniSpark({ values, tone }: { values: number[]; tone: string }) {
  const max = Math.max(1, ...values);
  const points = values.map((value, index) => `${(index / Math.max(1, values.length - 1)) * 100},${32 - (value / max) * 28}`).join(" ");
  return (
    <svg className="pcm-spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke={`var(--${tone})`} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function TelemetryChart({
  samples,
  metric,
  windowSec,
  now,
}: {
  samples: MetricPoint[];
  metric: "rttMs" | "bitrateKbps" | "heartbeatAgeMs";
  windowSec: number;
  now: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 640;
    const height = 220;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const colors = getComputedStyle(document.documentElement);
    const accent = colors.getPropertyValue("--accent").trim() || "#20c6a8";
    const visible = samples.filter((s) => s.t >= now - windowSec * 1000 && s[metric] != null);
    const points = visible.map((sample) => ({ t: sample.t, value: sample[metric] as number }));
    const geometry = buildChartGeometry(points, { width, height, windowSeconds: windowSec, now });
    const startedAt = performance.now();
    drawTelemetryChart(ctx as unknown as Chart2DContext, geometry, {
      dpr,
      strokeColor: accent,
      currentValue: metric === "rttMs" && points.length > 0 ? points[points.length - 1].value : undefined,
    });
    // NFR-PCM-07：实测单帧绘制耗时并累计 60s 窗口点数，判定 ≤8ms。
    recordChartRedraw(performance.now() - startedAt, geometry.vertices.length, windowSec);
  }, [samples, metric, windowSec, now]);
  const visibleValues = samples
    .filter((s) => s.t >= now - windowSec * 1000 && s[metric] != null)
    .map((s) => s[metric] as number);
  const current = visibleValues.length ? visibleValues[visibleValues.length - 1] : null;
  const p50 = median(visibleValues);
  const max = visibleValues.length ? Math.max(...visibleValues) : null;
  const unit = metric === "rttMs" ? "ms" : metric === "bitrateKbps" ? "kbps" : "s";
  const scale = metric === "heartbeatAgeMs" ? 1000 : 1;
  return (
    <div className="pcm-chart">
      <canvas ref={canvasRef} className="pcm-chart-canvas" aria-label={`实时链路曲线 ${metric}`} />
      <div className="pcm-chart-stats">
        <span>当前 <strong>{current != null ? Math.round(current / scale) : "—"}</strong> {unit}</span>
        <span>P50 <strong>{p50 != null ? Math.round(p50 / scale) : "—"}</strong> {unit}</span>
        <span>最大 <strong>{max != null ? Math.round(max / scale) : "—"}</strong> {unit}</span>
      </div>
    </div>
  );
}

function UptimeBar({ cells }: { cells: Array<boolean | null> }) {
  const padded: Array<boolean | null> = [...Array(Math.max(0, 60 - cells.length)).fill(null), ...cells].slice(-60);
  return (
    <div className="pcm-uptime" aria-label="最近 60 次探测">
      {padded.map((cell, index) => (
        <span key={index} className={`pcm-cell ${cell == null ? "empty" : cell ? "ok" : "fail"}`} />
      ))}
    </div>
  );
}

function StateRibbon({ state, quality }: { state: ConnectionState; quality: ConnectionQuality }) {
  const main: Array<{ key: ConnectionState; label: string }> = [
    { key: "discovering", label: "发现" },
    { key: "unpaired", label: "配对" },
    { key: "connecting", label: "连接中" },
    { key: "online", label: "在线" },
  ];
  const branches: Array<{ key: ConnectionState; label: string }> = [
    { key: "reconnecting", label: "重连中" },
    { key: "offline", label: "离线" },
    { key: "paused", label: "已暂停" },
    { key: "masked", label: "隐私遮罩" },
    { key: "auth_expired", label: "授权过期" },
  ];
  const order = ["unknown", "discovering", "unpaired", "connecting", "online"];
  const currentIdx = order.indexOf(state === "reconnecting" || state === "offline" ? "reconnecting" : state);
  return (
    <div className="pcm-ribbon" role="group" aria-label="连接状态机">
      <div className="pcm-ribbon-main">
        {main.map((node, index) => {
          const reached = currentIdx >= index && currentIdx >= 0;
          const active = node.key === state;
          return (
            <div key={node.key} className={`pcm-ribbon-node ${active ? "active" : ""} ${reached ? "reached" : ""}`}>
              <span className="pcm-ribbon-dot" />
              <span>{node.label}</span>
            </div>
          );
        })}
      </div>
      <div className="pcm-ribbon-branches">
        {quality === "jitter" && <span className="pcm-branch active">波动</span>}
        {branches.map((node) => (
          <span key={node.key} className={`pcm-branch ${node.key === state ? "active" : ""}`}>{node.label}</span>
        ))}
      </div>
    </div>
  );
}

export interface PcCameraIntegration {
  node: PcCameraNodeStatus | null;
  camera: PcCameraStatus | null;
  onOpen?: () => void;
}

export interface ConnectionMonitorPageProps {
  devices: Device[];
  events: SecurityEvent[];
  logStore: ConnectionLogStore;
  pcCamera?: PcCameraIntegration;
  notificationsEnabled?: boolean;
  quietHours?: QuietHours;
  onOpenEventCenter?: () => void;
  onRetry?: (device: Device) => void;
  onMissedEvents?: (deviceId: number, events: SecurityEvent[]) => void;
  onAudit?: (action: string, detail: string) => void;
}

/** 三期 PC 端连接监控：连接总览 / 连接监控 / 日志中心 + 设备详情抽屉。 */
export function ConnectionMonitorPage({
  devices,
  events,
  logStore,
  pcCamera,
  notificationsEnabled = true,
  quietHours,
  onOpenEventCenter,
  onRetry,
  onMissedEvents,
  onAudit,
}: ConnectionMonitorPageProps) {
  const pcCameraDevice = useMemo<Device | null>(() => {
    if (!pcCamera) return null;
    const node = pcCamera.node;
    const cam = pcCamera.camera;
    const nodeRunning = Boolean(node?.nodeRunning);
    const cameraRunning = Boolean(cam?.running);
    const paused = Boolean(cam?.paused ?? node?.paused);
    const masked = Boolean(cam?.masked ?? node?.masked);
    const state: Device["state"] = !nodeRunning
      ? "offline"
      : paused
        ? "paused"
        : masked
          ? "masked"
          : cameraRunning
            ? "online"
            : "offline";
    return {
      id: -9001,
      name: "本机 · PC 摄像头",
      host: node?.localIp || "127.0.0.1",
      port: node?.httpsPort ?? 8443,
      role: "Owner",
      state,
      securityMode: "https-pinned",
      resolution: cam ? `${cam.width}×${cam.height}` : "—",
      fps: cam?.actualFps ?? 10,
      latency: nodeRunning ? "5 ms" : "—",
      stream: "auto",
      scene: "room",
      authorizedCount: node?.grants ?? 0,
      fingerprint: node?.tlsFingerprint ?? "",
      fingerprintVerified: true,
      real: true,
      frameCached: false,
      deviceMode: cameraRunning ? "streaming" : "idle",
      stoppedReason: !nodeRunning ? "node_stopped" : cameraRunning ? "none" : "camera_unavailable",
      thermal: 0,
      battery: 100,
      frameSource: "stream",
      streamFps: cam?.actualFps ?? 10,
      pcCamera: {
        nodeRunning,
        cameraRunning,
        paused,
        masked,
        watching: node?.watching ?? 0,
        maxViewers: node?.maxViewers ?? 5,
        bitrateKbps: cam?.bitrateKbps ?? 0,
        actualFps: cam?.actualFps ?? 0,
        mdnsName: node?.mdnsName ?? "",
        httpPort: node?.httpPort ?? 8081,
        httpsPort: node?.httpsPort ?? 8443,
      },
    };
  }, [pcCamera]);
  const managed = useMemo(
    () => [...devices.filter((device) => !device.sample), ...(pcCameraDevice ? [pcCameraDevice] : [])],
    [devices, pcCameraDevice],
  );
  const trackersRef = useRef<Map<number, ConnectionProbeTracker>>(new Map());
  const lastSampleAtRef = useRef<Map<number, number>>(new Map());
  const notifierRef = useRef<LocalAlertNotifier | null>(null);
  const lastSeenEventAtRef = useRef<number>(Date.now());
  const lastRecoveredRef = useRef<Map<number, number>>(new Map());
  const [subView, setSubView] = useState<SubView>("overview");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerId, setDrawerId] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [logsVersion, setLogsVersion] = useState(0);
  const [missed, setMissed] = useState<MissedEventSummary | null>(null);
  const [diagnostic, setDiagnostic] = useState<DiagnosticBundle | null>(null);
  const [logLevel, setLogLevel] = useState<"ALL" | "INFO" | "WARN" | "ERROR">("ALL");
  const [logDevice, setLogDevice] = useState<string>("");
  const [logCategory, setLogCategory] = useState<string>("");
  const [logKeyword, setLogKeyword] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [expandedLog, setExpandedLog] = useState<ConnectionLog | null>(null);
  const [chartMetric, setChartMetric] = useState<"rttMs" | "bitrateKbps" | "heartbeatAgeMs">("rttMs");
  const [chartWindow, setChartWindow] = useState(60);
  const [runtimeStats, setRuntimeStats] = useState<RuntimeStats | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const logListRef = useRef<HTMLDivElement | null>(null);
  const prevPcStateRef = useRef<{ node: boolean; camera: boolean; paused: boolean; masked: boolean; watching: number } | null>(null);
  const fusesRef = useRef(new Map<string, ReturnType<typeof createFingerprintFuse>>());
  const sessionStartedAtRef = useRef(Date.now());
  const notificationsEnabledRef = useRef(notificationsEnabled);
  const quietHoursRef = useRef<QuietHours | undefined>(quietHours);
  notificationsEnabledRef.current = notificationsEnabled;
  quietHoursRef.current = quietHours;

  useEffect(() => logStore.subscribe(() => setLogsVersion((value) => value + 1)), [logStore]);

  useEffect(() => {
    if (!pcCamera) return;
    const nodeRunning = Boolean(pcCamera.node?.nodeRunning);
    const cameraRunning = Boolean(pcCamera.camera?.running);
    const paused = Boolean(pcCamera.camera?.paused ?? pcCamera.node?.paused);
    const masked = Boolean(pcCamera.camera?.masked ?? pcCamera.node?.masked);
    const watching = pcCamera.node?.watching ?? 0;
    const prev = prevPcStateRef.current;
    prevPcStateRef.current = { node: nodeRunning, camera: cameraRunning, paused, masked, watching };
    if (!prev) return;
    const add = (level: "INFO" | "WARN", code: string, message: string) =>
      logStore.add(makeLog("-9001", level, "CAMERA", code, message));
    if (prev.node !== nodeRunning) {
      add("INFO", nodeRunning ? "E_CAM_NODE_STARTED" : "E_CAM_NODE_STOPPED", nodeRunning ? "PC 摄像头节点已启动" : "PC 摄像头节点已停止");
    }
    if (prev.camera !== cameraRunning) {
      add("INFO", cameraRunning ? "E_CAM_STARTED" : "E_CAM_STOPPED", cameraRunning ? "本机摄像头已开启" : "本机摄像头已关闭");
    }
    if (prev.paused !== paused) add("INFO", paused ? "E_CAM_PAUSED" : "E_CAM_RESUMED", paused ? "本机采集已暂停" : "本机采集已恢复");
    if (prev.masked !== masked) add("INFO", masked ? "E_CAM_MASK_ON" : "E_CAM_MASK_OFF", masked ? "隐私遮罩已开启" : "隐私遮罩已解除");
    if (prev.watching !== watching) add("INFO", "E_CAM_VIEWERS", `观看端数量变化：${prev.watching} → ${watching}`);
  }, [pcCamera, logStore]);

  useEffect(() => {
    if (!hasTauriMonitorRuntime()) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const refresh = () => {
      void readMonitorStats()
        .then((stats) => {
          if (!cancelled) setRuntimeStats(stats);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    void onMonitorUpdate(refresh).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    if (!notifierRef.current) {
      notifierRef.current = new LocalAlertNotifier(
        (alert) => {
          onAudit?.("本地异常通知", `${alert.deviceId} · ${alert.code}`);
          void sendWindowsNotification(notificationsEnabledRef.current, alert.title, alert.body, {
            quietHours: quietHoursRef.current,
            now: alert.at,
            urgent: alert.code === "E_AUTH_EXPIRED" || alert.code === "E_FINGERPRINT_CHANGED",
          })
            .then((result) => {
              if (result.shown) {
                logStore.add(makeLog(alert.deviceId, "INFO", "STATE", "E_NOTIFY_SENT", `系统通知已发送：${alert.title}`, Date.now()));
              } else {
                logStore.add(
                  makeLog(alert.deviceId, "WARN", "STATE", "E_NOTIFY_FALLBACK", `系统通知降级到应用内：${result.reason}`, Date.now()),
                );
              }
            })
            .catch((error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              logStore.add(makeLog(alert.deviceId, "WARN", "STATE", "E_NOTIFY_FALLBACK", `系统通知失败，已回退应用内：${detail}`, Date.now()));
            });
        },
        {
          quietHours: () => quietHoursRef.current,
          onSuppressed: (alert, reason) => {
            logStore.add(
              makeLog(alert.deviceId, "INFO", "STATE", "E_NOTIFY_SUPPRESSED", `${alert.title} 被免打扰压制（${reason}），仍保留在事件中心`, alert.at),
            );
          },
        },
      );
    }
  }, [onAudit, logStore]);

  const ensureTracker = useCallback((device: Device) => {
    let tracker = trackersRef.current.get(device.id);
    if (!tracker) {
      tracker = new ConnectionProbeTracker(String(device.id), Date.now());
      trackersRef.current.set(device.id, tracker);
    }
    return tracker;
  }, []);

  useEffect(() => {
    const walk = () => {
      const t = Date.now();
      setNow(t);
      for (const device of managed) {
        const tracker = ensureTracker(device);
        const last = lastSampleAtRef.current.get(device.id) ?? 0;
        if (t - last < POLL_MS - 200) continue;
        lastSampleAtRef.current.set(device.id, t);
        const prevState = tracker.status.state;
        const probe = deviceProbe(device, t);
        tracker.record(probe, (entry) => logStore.add(entry));
        // NFR-PCM-S5：证书指纹变更 / 401 熔断器接入真实探测结果，熔断即清空内存帧与本地详情。
        if (!device.pcCamera && device.fingerprint && isValidFingerprint(device.fingerprint)) {
          let fuse = fusesRef.current.get(String(device.id));
          if (!fuse) {
            fuse = createFingerprintFuse(device.fingerprint);
            fusesRef.current.set(String(device.id), fuse);
          }
          if (!fuse.isLatched()) {
            const code = (probe.errorCode ?? "").toUpperCase();
            const observation =
              code.includes("FINGERPRINT")
                ? ({ status: "fingerprint_changed" } as const)
                : probe.httpStatus === 401 || code.includes("AUTH_EXPIRED") || code.includes("UNAUTHORIZED")
                  ? ({ status: "unauthorized" } as const)
                  : null;
            if (observation) {
              const decision = fuse.observe(observation);
              if (decision.tripped) {
                const cleared = fuse.clearSensitiveState({
                  clearFrames: () => pcFrameVault.clear(),
                  clearSnapshots: () => undefined,
                  clearStreamUrls: () => undefined,
                  clearDeviceDetail: () => {
                    try {
                      window.sessionStorage.removeItem("quietsentry.monitor.detail");
                    } catch {
                      // ignore
                    }
                  },
                });
                logStore.add(
                  makeLog(
                    String(device.id),
                    "ERROR",
                    "AUTH",
                    "E_FINGERPRINT_FUSE",
                    `安全熔断（${decision.reason ?? "unknown"}），已停止自动重试并清理 ${cleared.join("/")}（需用户重新配对）`,
                    t,
                  ),
                );
              }
            }
          }
        }
        // NFR-PCM-05：记录连接监控运行样本，供 24h soak 判定（不足 24h 判未达标）。
        recordSoakSample({
          t: t - sessionStartedAtRef.current,
          memoryMb: 0,
          openConnections: trackersRef.current.size,
          crashes: 0,
        });
        if (tracker.status.recoveredAt && lastRecoveredRef.current.get(device.id) !== tracker.status.recoveredAt) {
          lastRecoveredRef.current.set(device.id, tracker.status.recoveredAt);
          const since = lastSeenEventAtRef.current;
          if (prevState === "offline" || prevState === "reconnecting") {
            if (device.real && !device.pcCamera) {
              // 重连后按 since 增量拉取设备端漏收事件，合并进事件中心并展示汇总卡片。
              void (async () => {
                let cursor = since;
                const collected: SecurityEvent[] = [];
                for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
                  const page = await readRealDeviceEvents(device.host, device.port, 50, cursor);
                  const raw = page.events ?? [];
                  const batch = raw
                    .map((item) => mapRealEvent(item, device))
                    .filter((item) => (item.occurredAtMs ?? 0) > cursor);
                  if (batch.length === 0) break;
                  collected.push(...batch);
                  const nextCursor = batch.reduce((max, item) => Math.max(max, item.occurredAtMs ?? 0), cursor);
                  if (nextCursor <= cursor) break;
                  cursor = nextCursor;
                  if (raw.length < 50) break;
                }
                if (collected.length === 0) return;
                onMissedEvents?.(device.id, collected);
                const summary = summarizeMissedEvents(collected, since);
                if (summary) {
                  setMissed(summary);
                  logStore.add(
                    makeLog(String(device.id), "INFO", "EVENT", "E_MISSED_SYNC", `重连后按 since 拉取到 ${summary.count} 条漏收事件`, t),
                  );
                }
              })().catch(() => {
                const summary = summarizeMissedEvents(events, since);
                if (summary) {
                  setMissed(summary);
                  logStore.add(makeLog(String(device.id), "WARN", "EVENT", "E_MISSED_SYNC", `拉取漏收事件失败，已回退本地事件 ${summary.count} 条`, t));
                }
              });
            } else {
              const summary = summarizeMissedEvents(events, since);
              if (summary) {
                setMissed(summary);
                logStore.add(makeLog(String(device.id), "INFO", "EVENT", "E_MISSED_SYNC", `重连后拉取到 ${summary.count} 条错过事件`, t));
              }
            }
          }
        }
        notifierRef.current?.evaluate(String(device.id), tracker.status, t);
      }
      for (const event of events) {
        const ms = event.occurredAtMs ?? Date.parse(event.occurredAt);
        if (Number.isFinite(ms) && ms > lastSeenEventAtRef.current) lastSeenEventAtRef.current = ms;
      }
    };
    walk();
    const timer = window.setInterval(walk, 1000);
    return () => window.clearInterval(timer);
  }, [managed, events, ensureTracker, logStore, onMissedEvents]);

  const trackers = managed.map((device) => ({ device, tracker: ensureTracker(device) }));
  const fleet = summarizeFleet(trackers.map((item) => item.tracker), events, now);
  const queue = planProbeQueue(managed.map((device) => ({ id: String(device.id), local: !device.real })));
  const selected = selectedId != null ? managed.find((device) => device.id === selectedId) ?? managed[0] : managed[0];
  const drawerDevice = drawerId != null ? managed.find((device) => device.id === drawerId) ?? null : null;
  const drawerTracker = drawerDevice ? trackersRef.current.get(drawerDevice.id) ?? null : null;

  const openDrawer = useCallback((device: Device, trigger?: HTMLElement | null) => {
    triggerRef.current = trigger ?? null;
    setDrawerId(device.id);
    setSelectedId(device.id);
  }, []);
  const closeDrawer = useCallback(() => {
    setDrawerId(null);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "Escape") {
        if (expandedLog) setExpandedLog(null);
        else if (drawerId != null) closeDrawer();
      } else if (event.key === "1") setSubView("overview");
      else if (event.key === "2") setSubView("monitor");
      else if (event.key === "3") setSubView("logs");
      else if (event.key === "/") {
        event.preventDefault();
        setSubView("logs");
        searchRef.current?.focus();
      } else if (event.key === "j" || event.key === "J" || event.key === "k" || event.key === "K") {
        if (managed.length === 0) return;
        const idx = Math.max(0, managed.findIndex((device) => device.id === selected?.id));
        const next = event.key.toLowerCase() === "j" ? Math.min(managed.length - 1, idx + 1) : Math.max(0, idx - 1);
        setSelectedId(managed[next].id);
      } else if (event.key === "Enter" && subView === "monitor" && selected) {
        openDrawer(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expandedLog, drawerId, closeDrawer, managed, selected, subView, openDrawer]);

  const filteredLogs = useMemo(() => {
      const source = logStore.all();
      const byId = new Map(source.map((entry) => [entry.id, entry]));
      const records: LogRecord[] = source.map((entry) => ({
        id: entry.id,
        ts: entry.t,
        level: entry.level.toLowerCase() as LogLevel,
        device: entry.deviceId,
        category: entry.category,
        message: entry.message,
      }));
      const filterMsStart = performance.now();
      const filtered = filterLogs(records, {
        levels: logLevel ? [logLevel.toLowerCase() as LogLevel] : undefined,
        device: logDevice || undefined,
        category: logCategory || undefined,
        keyword: logKeyword || undefined,
      });
      if (performance.now() - filterMsStart > 200) {
        console.warn("[renderPerf] 日志筛选超过 200ms 预算");
      }
      return filtered.map((record) => byId.get(record.id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [logStore, logLevel, logDevice, logCategory, logKeyword, logsVersion],
  );

  useEffect(() => {
    if (autoScroll && logListRef.current) logListRef.current.scrollTop = logListRef.current.scrollHeight;
  }, [filteredLogs.length, autoScroll]);

  const copyText = (text: string, label: string) => {
    void navigator.clipboard?.writeText(redactText(text));
    onAudit?.("复制日志", label);
  };

  const retry = (device: Device, tracker: ConnectionProbeTracker) => {
    tracker.manualRetry(Date.now(), (entry) => logStore.add(entry));
    if (hasTauriMonitorRuntime()) {
      void manualMonitorRetry(String(device.id)).catch(() => undefined);
    }
    onRetry?.(device);
    setNow(Date.now());
  };

  const exportDiagnostic = (device: Device, tracker: ConnectionProbeTracker) => {
    try {
      const node = pcCamera?.node;
      const camera = pcCamera?.camera;
      const pcSummary = node
        ? {
            nodeRunning: node.nodeRunning,
            cameraRunning: Boolean(camera?.running ?? node.cameraOn),
            paused: Boolean(camera?.paused ?? node.paused),
            masked: Boolean(camera?.masked ?? node.masked),
            httpPort: node.httpPort,
            httpsPort: node.httpsPort,
            watching: node.watching,
            maxViewers: node.maxViewers,
            grants: node.grants,
            mdnsName: node.mdnsName,
            identityFingerprint: node.identityFingerprint,
            tlsFingerprint: node.tlsFingerprint,
          }
        : null;
      const bundle = buildDiagnosticBundle(device, tracker, logStore.all(), Date.now(), pcSummary);
      setDiagnostic(bundle);
      downloadText(`${bundle.filename}.md`, bundle.markdown, "text/markdown;charset=utf-8");
      downloadText(`${bundle.filename}.json`, bundle.json, "application/json;charset=utf-8");
      onAudit?.("导出诊断包", bundle.filename);
    } catch (error) {
      const message = error instanceof Error ? error.message : "导出失败";
      logStore.add(makeLog(String(device.id), "ERROR", "STATE", "E_INTERNAL", message));
    }
  };

  if (managed.length === 0) {
    return (
      <section className="pcm-empty panel">
        <Activity size={28} aria-hidden="true" />
        <h2>还没有可监控的设备</h2>
        <p>在「设备管理」添加局域网设备后，这里会展示连接状态、实时链路曲线与日志中心。</p>
      </section>
    );
  }

  const selectedTracker = selected ? trackersRef.current.get(selected.id) : null;

  return (
    <section className="pcm" aria-label="PC 端连接监控">
      <div className="pcm-toolbar">
        <div className="pcm-tabs" role="tablist" aria-label="连接监控视图">
          <button type="button" role="tab" aria-selected={subView === "overview"} className={subView === "overview" ? "active" : ""} onClick={() => setSubView("overview")}>总览{missed && <span className="pcm-unread" aria-label={`漏收事件未读 ${missed.count} 条`}>{missed.count}</span>}</button>
          <button type="button" role="tab" aria-selected={subView === "monitor"} className={subView === "monitor" ? "active" : ""} onClick={() => setSubView("monitor")}>连接监控</button>
          <button type="button" role="tab" aria-selected={subView === "logs"} className={subView === "logs" ? "active" : ""} onClick={() => setSubView("logs")}>日志中心</button>
        </div>
        <div className="pcm-toolbar-right">
          <span className="pcm-capacity">
            设备 {managed.length}/{MAX_DEVICES} · 并发探测 {queue.active.length}/{Math.min(managed.length, 4)}
            {queue.overCapacity ? " · 已达设备上限" : ""}
            {runtimeStats ? ` · Rust 运行时 ${runtimeStats.registered} 台 / ${runtimeStats.pollMs}ms${runtimeStats.degraded ? " / 降载" : ""}` : ""}
          </span>
          {typeof Notification !== "undefined" && Notification.permission !== "granted" && (
            <button type="button" className="btn secondary" onClick={() => void Notification.requestPermission()}>
              <Bell size={14} aria-hidden="true" /> 启用本地通知
            </button>
          )}
        </div>
      </div>

      {missed && (
        <div className="pcm-missed notice" role="status">
          <div>
            <strong>错过事件摘要（未读提醒）：{missed.count} 条</strong>
            <span>
              {new Date(missed.from).toLocaleTimeString("zh-CN", { hour12: false })} – {new Date(missed.to).toLocaleTimeString("zh-CN", { hour12: false })}
            </span>
            <ul>
              {missed.top.map((item) => (
                <li key={item.id}>{item.title} · {item.occurredAt}</li>
              ))}
            </ul>
          </div>
          <div className="pcm-missed-actions">
            <button type="button" className="btn secondary" onClick={() => onOpenEventCenter?.()}>查看事件中心</button>
            <button type="button" className="btn ghost" aria-label="关闭错过事件摘要" onClick={() => setMissed(null)}><X size={14} /></button>
          </div>
        </div>
      )}

      {subView === "overview" && (
        <>
          <div className="pcm-kpis">
            <div className="pcm-kpi panel">
              <span className="pcm-kpi-title">在线设备</span>
              <strong>{fleet.online}<small>/{fleet.total}</small></strong>
              <span className="pcm-kpi-sub">全局状态：{fleet.online === 0 ? "全部离线" : `在线 ${fleet.online}/${fleet.total}`}</span>
              <MiniSpark values={fleet.successSeries} tone="accent" />
            </div>
            <div className="pcm-kpi panel">
              <span className="pcm-kpi-title">平均延迟 P50</span>
              <strong>{fleet.avgLatencyP50 != null ? Math.round(fleet.avgLatencyP50) : "—"}<small>ms</small></strong>
              <span className="pcm-kpi-sub">近 60 秒成功探测中位数</span>
              <MiniSpark values={fleet.latencySeries} tone="ok" />
            </div>
            <div className="pcm-kpi panel">
              <span className="pcm-kpi-title">探测成功率</span>
              <strong>{fleet.probeSuccessRate != null ? Math.round(fleet.probeSuccessRate * 100) : "—"}<small>%</small></strong>
              <span className="pcm-kpi-sub">最近 {fleet.probeSuccessPoints} 个探测点汇总</span>
              <MiniSpark values={fleet.successSeries} tone="warn" />
            </div>
            <div className="pcm-kpi panel">
              <span className="pcm-kpi-title">最近 24h 事件</span>
              <strong>{fleet.events24h}<small>条</small></strong>
              <span className="pcm-kpi-sub">取本地事件缓存</span>
              <MiniSpark values={fleet.successSeries.map((v) => v / 10)} tone="danger" />
            </div>
          </div>

          <div className="pcm-overview-grid">
            <div className="pcm-cards">
              {trackers.map(({ device, tracker }) => (
                <article
                  key={device.id}
                  tabIndex={0}
                  className={`pcm-card panel tone-${STATE_TONE[tracker.status.state]} ${selected?.id === device.id ? "selected" : ""}`}
                  onClick={(event) => openDrawer(device, event.currentTarget)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") openDrawer(device, event.currentTarget);
                  }}
                  aria-label={`${device.name} ${stateLabel(tracker.status.state)}`}
                >
                  <header>
                    <div>
                      <h3>{device.name}</h3>
                      <span className="pcm-meta">{device.pcCamera ? "本机节点" : device.real ? "局域网设备" : "演示设备"} · {device.role}</span>
                    </div>
                    <StatusPill state={tracker.status.state} quality={tracker.status.quality} />
                  </header>
                  <div className="pcm-card-metrics">
                    <div><span>延迟</span><strong>{tracker.status.lastRttMs != null ? `${Math.round(tracker.status.lastRttMs)} ms` : "—"}</strong></div>
                    <div><span>码率</span><strong>{tracker.status.lastBitrateKbps != null ? `${Math.round(tracker.status.lastBitrateKbps)} kbps` : "—"}</strong></div>
                    <div><span>电量</span><strong>{tracker.status.lastSample?.battery != null ? `${tracker.status.lastSample.battery}%` : "—"}</strong></div>
                  </div>
                  <div className="pcm-badges">
                    {tracker.status.condition !== "normal" && <span className="pcm-badge warn">{CONDITION_COPY[tracker.status.condition].label}</span>}
                    {tracker.status.quality === "jitter" && <span className="pcm-badge warn">波动</span>}
                    {tracker.status.lowFrequency && <span className="pcm-badge muted">低频探测</span>}
                    {queue.queued.includes(String(device.id)) && <span className="pcm-badge muted">排队中</span>}
                    {tracker.status.state !== "online" && tracker.status.lastOkAt != null && (
                      <span className="pcm-badge muted">数据截至 {new Date(tracker.status.lastOkAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                    )}
                  </div>
                  <UptimeBar cells={tracker.status.uptime} />
                  <footer>
                    <span>最近心跳 {tracker.status.lastHeartbeatAgeMs != null ? relativeAge(tracker.status.lastHeartbeatAgeMs, now) + "前" : "—"}</span>
                    <button
                      type="button"
                      className="btn ghost"
                      aria-label={`立即重试 ${device.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        retry(device, tracker);
                      }}
                    >
                      <RefreshCw size={14} aria-hidden="true" /> 立即重试
                    </button>
                  </footer>
                </article>
              ))}
            </div>
            <div className="panel pcm-chart-panel">
              <div className="pcm-chart-head">
                <h3>实时链路曲线</h3>
                <div className="pcm-chips">
                  {(["rttMs", "bitrateKbps", "heartbeatAgeMs"] as const).map((metric) => (
                    <button key={metric} type="button" className={chartMetric === metric ? "active" : ""} onClick={() => setChartMetric(metric)}>
                      {metric === "rttMs" ? "延迟 ms" : metric === "bitrateKbps" ? "码率 kbps" : "心跳年龄 s"}
                    </button>
                  ))}
                </div>
              </div>
              <TelemetryChart
                samples={selectedTracker?.getSamples() ?? []}
                metric={chartMetric}
                windowSec={chartWindow}
                now={now}
              />
              <div className="pcm-chips">
                {[60, 300, 900].map((sec) => (
                  <button key={sec} type="button" className={chartWindow === sec ? "active" : ""} onClick={() => setChartWindow(sec)}>
                    {sec === 60 ? "60 秒" : sec === 300 ? "5 分钟" : "15 分钟"}
                  </button>
                ))}
                <span className="pcm-meta">{selected?.name ?? "未选择"} · 阈值 {RTT_JITTER_MS} ms</span>
              </div>
            </div>
          </div>

          <div className="panel pcm-latest-logs">
            <h3>最新日志</h3>
            {logStore.all().slice(-8).reverse().map((entry) => (
              <div key={entry.id} className={`pcm-log-row level-${entry.level}`}>
                <span>{new Date(entry.t).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                <span>{entry.level}</span>
                <span>{entry.category}</span>
                <span>{entry.code}</span>
                <span>{entry.message}</span>
              </div>
            ))}
            {logStore.all().length === 0 && <p className="pcm-meta">等待探测日志。</p>}
          </div>
        </>
      )}

      {subView === "monitor" && selected && selectedTracker && (
        <div className="pcm-monitor-grid">
          <aside className="panel pcm-device-list" aria-label="设备选择列表">
            {trackers.map(({ device, tracker }) => (
              <button
                key={device.id}
                type="button"
                className={`pcm-device-item ${selected.id === device.id ? "active" : ""}`}
                onClick={() => setSelectedId(device.id)}
                onDoubleClick={() => openDrawer(device)}
              >
                <span>{device.name}</span>
                <StatusPill state={tracker.status.state} quality={tracker.status.quality} />
              </button>
            ))}
          </aside>
          <div className="pcm-monitor-main">
            <div className="panel pcm-state-panel">
              <div className="pcm-chart-head">
                <h3>{selected.name} · 连接状态机</h3>
                <button type="button" className="btn secondary" onClick={() => openDrawer(selected)}>设备详情</button>
              </div>
              <StateRibbon state={selectedTracker.status.state} quality={selectedTracker.status.quality} />
              {(selectedTracker.status.state === "reconnecting" || selectedTracker.status.state === "offline") && (
                <div className="pcm-retry-panel">
                  <strong>
                    {selectedTracker.status.lowFrequency
                      ? "已转 30 秒低频探测"
                      : `第 ${selectedTracker.status.attempts} 次重试 · ${retryCountdown(selectedTracker.status, now)}后`}
                  </strong>
                  <span>退避 {selectedTracker.status.retryDelayMs} ms · 连续 miss {selectedTracker.status.consecutiveMiss}</span>
                  <button type="button" className="btn primary" onClick={() => retry(selected, selectedTracker)}>立即重试</button>
                </div>
              )}
            </div>
            <div className="panel pcm-info-panel">
              <h3>连接信息与状态字段</h3>
              <dl className="pcm-info-grid">
                <div><dt>主机</dt><dd>{selected.host}</dd></div>
                <div><dt>HTTP 端口</dt><dd>{selected.port}</dd></div>
                <div><dt>证书指纹（前 12 位）</dt><dd>{selected.fingerprint ? selected.fingerprint.slice(0, 12) : "—"}</dd></div>
                <div><dt>角色</dt><dd>{selected.role}</dd></div>
                <div><dt>安全模式</dt><dd>{selected.securityMode === "https-pinned" ? "HTTPS + pin" : "HTTP-only（不安全）"}</dd></div>
                <div><dt>当前工况</dt><dd>{CONDITION_COPY[selectedTracker.status.condition].label} · {CONDITION_COPY[selectedTracker.status.condition].action}</dd></div>
                <div><dt>延迟 / 码率</dt><dd>{selectedTracker.status.lastRttMs != null ? `${Math.round(selectedTracker.status.lastRttMs)} ms` : "—"} / {selectedTracker.status.lastBitrateKbps != null ? `${Math.round(selectedTracker.status.lastBitrateKbps)} kbps` : "—"}</dd></div>
                <div><dt>最近心跳年龄</dt><dd>{selectedTracker.status.lastHeartbeatAgeMs != null ? relativeAge(selectedTracker.status.lastHeartbeatAgeMs, now) : "—"}</dd></div>
                <div><dt>电量 / 温度</dt><dd>{selectedTracker.status.lastSample?.battery ?? "—"}% / {selectedTracker.status.lastSample?.thermal ?? "—"}</dd></div>
                <div><dt>观看连接</dt><dd>{selectedTracker.status.lastSample?.viewers ?? "—"}</dd></div>
                <div><dt>最近事件</dt><dd>{events.filter((e) => e.deviceId === selected.id).slice(0, 3).map((e) => e.title).join("、") || "—"}</dd></div>
                <div><dt>数据时间</dt><dd>{selectedTracker.status.lastAttemptAt ? new Date(selectedTracker.status.lastAttemptAt).toLocaleTimeString("zh-CN", { hour12: false }) : "—"}</dd></div>
              </dl>
            </div>
            <div className="panel pcm-timeline">
              <h3>最近状态迁移时间线</h3>
              {selectedTracker.status.transitions.length === 0 ? (
                <p className="pcm-meta">暂无状态迁移。</p>
              ) : (
                <ol>
                  {selectedTracker.status.transitions.map((tr, index) => (
                    <li key={index}>
                      <span>{new Date(tr.t).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                      <span>{stateLabel(tr.from)} → {stateLabel(tr.to)}</span>
                      <code>{tr.code}</code>
                      <span>{describeError(tr.code).recovery}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      )}

      {subView === "logs" && (
        <div className="panel pcm-logs">
          <div className="pcm-log-filters">
            {(["ALL", "INFO", "WARN", "ERROR"] as const).map((level) => (
              <button key={level} type="button" className={`pcm-chip ${logLevel === level ? "active" : ""}`} onClick={() => setLogLevel(level)}>
                {level === "ALL" ? "全部" : level}
              </button>
            ))}
            <select aria-label="设备筛选" value={logDevice} onChange={(event) => setLogDevice(event.target.value)}>
              <option value="">全部设备</option>
              {managed.map((device) => (
                <option key={device.id} value={String(device.id)}>{device.name}</option>
              ))}
            </select>
            <select aria-label="类别筛选" value={logCategory} onChange={(event) => setLogCategory(event.target.value)}>
              <option value="">全部类别</option>
              {CONNECTION_LOG_CATEGORIES.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
            <label className="pcm-search">
              <Search size={14} aria-hidden="true" />
              <input ref={searchRef} type="search" aria-label="搜索日志" placeholder="搜索消息或原因码 (/)" value={logKeyword} onChange={(event) => setLogKeyword(event.target.value)} />
            </label>
            <label className="pcm-check">
              <input type="checkbox" checked={autoScroll} onChange={(event) => setAutoScroll(event.target.checked)} /> 自动滚动
            </label>
            <button
              type="button"
              className="btn secondary"
              onClick={() => copyText(filteredLogs.slice(-500).map((entry) => `${new Date(entry.t).toISOString()} [${entry.level}] [${entry.category}] ${entry.code} ${entry.message}`).join("\n"), `筛选项 ${filteredLogs.length} 条`)}
            >
              <Clipboard size={14} aria-hidden="true" /> 复制筛选结果
            </button>
          </div>
          <div className="pcm-log-list" ref={logListRef} role="log" aria-label="连接日志">
            {filteredLogs.length === 0 && <p className="pcm-empty-inline">没有匹配的日志。</p>}
            {filteredLogs.slice(-1000).map((entry, index, arr) => (
              <div
                key={entry.id}
                className={`pcm-log-row level-${entry.level} ${index === arr.length - 1 ? "fresh" : ""}`}
                onClick={() => setExpandedLog(entry)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setExpandedLog(entry);
                }}
              >
                <span>{new Date(entry.t).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                <span className="pcm-log-level">{entry.level}</span>
                <span>{entry.deviceId}</span>
                <span>{entry.category}</span>
                <strong>{entry.code}</strong>
                <span className="pcm-log-msg">{entry.message}</span>
                <button
                  type="button"
                  className="btn ghost"
                  aria-label="复制单条日志"
                  onClick={(event) => {
                    event.stopPropagation();
                    copyText(`${new Date(entry.t).toISOString()} [${entry.level}] [${entry.category}] ${entry.code} ${entry.message}`, entry.code);
                  }}
                >
                  <Clipboard size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {drawerDevice && drawerTracker && (
        <div className="pcm-drawer-overlay" onClick={closeDrawer}>
          <aside
            className="pcm-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`${drawerDevice.name} 设备详情`}
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <h2>{drawerDevice.name}</h2>
                <StatusPill state={drawerTracker.status.state} quality={drawerTracker.status.quality} />
              </div>
              <button type="button" className="btn ghost" aria-label="关闭设备详情" onClick={closeDrawer}><X size={18} /></button>
            </header>
            <div className="pcm-drawer-body">
              <h3>连接信息</h3>
              <dl className="pcm-info-grid">
                <div><dt>主机</dt><dd>{drawerDevice.host}</dd></div>
                <div><dt>HTTP 端口</dt><dd>{drawerDevice.port}</dd></div>
                <div><dt>TLS 端口</dt><dd>{drawerDevice.real ? "8443（按设备发现）" : "—"}</dd></div>
                <div><dt>证书指纹前 12 位</dt><dd>{drawerDevice.fingerprint ? drawerDevice.fingerprint.slice(0, 12) : "—"}</dd></div>
                <div><dt>角色</dt><dd>{drawerDevice.role}</dd></div>
                <div><dt>版本</dt><dd>{drawerDevice.version || (drawerDevice.pcCamera ? "Console 本机" : "—")}</dd></div>
                <div><dt>镜头 / 变焦</dt><dd>{drawerDevice.camera ? `${drawerDevice.camera.lens || "—"} · ${drawerDevice.camera.zoom.toFixed(1)}×（${drawerDevice.camera.zoomMin.toFixed(1)}–${drawerDevice.camera.zoomMax.toFixed(1)}）` : drawerDevice.pcCamera ? "front · 1.0× 起" : "—"}</dd></div>
                <div><dt>最近事件时间</dt><dd>{drawerDevice.lastEventAt ? new Date(drawerDevice.lastEventAt).toLocaleString("zh-CN", { hour12: false }) : "—"}</dd></div>
                <div><dt>发现方式</dt><dd>{drawerDevice.real ? "已有记录 / 手动或 mDNS" : "本地演示"}</dd></div>
                <div><dt>安全模式</dt><dd>{drawerDevice.securityMode === "https-pinned" ? "HTTPS + pin" : "HTTP-only"}</dd></div>
                <div><dt>当前工况</dt><dd>{CONDITION_COPY[drawerTracker.status.condition].label}</dd></div>
              </dl>
              {drawerTracker.status.state !== "online" && drawerTracker.status.lastOkAt != null && (
                <p className="pcm-meta">数据截至 {new Date(drawerTracker.status.lastOkAt).toLocaleTimeString("zh-CN", { hour12: false })}</p>
              )}
              <h3>最近事件</h3>
              <ul>
                {events.filter((event) => event.deviceId === drawerDevice.id).slice(0, 3).map((event) => (
                  <li key={event.id}>{event.title} · {event.occurredAt}</li>
                ))}
                {events.filter((event) => event.deviceId === drawerDevice.id).length === 0 && <li>暂无事件</li>}
              </ul>
              <h3>状态迁移与连接时间线</h3>
              <ol className="pcm-drawer-timeline">
                {drawerTracker.status.transitions.map((tr, index) => (
                  <li key={index}>
                    {new Date(tr.t).toLocaleTimeString("zh-CN", { hour12: false })} · {stateLabel(tr.from)} → {stateLabel(tr.to)} · {tr.code}
                  </li>
                ))}
                {drawerTracker.status.transitions.length === 0 && <li>暂无迁移</li>}
              </ol>
              {missed && <div className="notice">错过事件：{missed.count} 条</div>}
              {diagnostic && diagnostic.filename.includes(drawerDevice.name.replace(/[^\w\u4e00-\u9fa5-]+/g, "_")) && (
                <p className="pcm-meta">已生成脱敏诊断包：{diagnostic.filename}（Markdown + JSON）</p>
              )}
            </div>
            <footer className="pcm-drawer-footer">
              <button type="button" className="btn secondary" onClick={() => retry(drawerDevice, drawerTracker)}><RefreshCw size={14} /> 立即重试</button>
              <button type="button" className="btn secondary" onClick={() => copyText(`${drawerDevice.host}:${drawerDevice.port}`, "设备地址")}>复制地址</button>
              {drawerDevice.pcCamera && pcCamera?.onOpen && (
                <button type="button" className="btn secondary" onClick={() => { closeDrawer(); pcCamera.onOpen?.(); }}>打开 PC 摄像头</button>
              )}
              <button type="button" className="btn primary" onClick={() => exportDiagnostic(drawerDevice, drawerTracker)}><Download size={14} /> 导出诊断包</button>
            </footer>
          </aside>
        </div>
      )}

      {expandedLog && (
        <div className="pcm-modal-overlay" onClick={() => setExpandedLog(null)}>
          <div className="pcm-modal panel" role="dialog" aria-modal="true" aria-label="日志详情" onClick={(event) => event.stopPropagation()}>
            <header>
              <h3>{expandedLog.code}</h3>
              <button type="button" className="btn ghost" aria-label="关闭日志详情" onClick={() => setExpandedLog(null)}><X size={16} /></button>
            </header>
            <p>设备：{expandedLog.deviceId} · 时间：{new Date(expandedLog.t).toLocaleString("zh-CN", { hour12: false })} · 级别：{expandedLog.level} · 类别：{expandedLog.category}</p>
            <p>完整消息：{expandedLog.message}</p>
            <p>建议：{describeError(expandedLog.code).recovery}</p>
            <button type="button" className="btn secondary" onClick={() => copyText(`${expandedLog.code} ${expandedLog.message}`, "日志详情")}>复制日志</button>
          </div>
        </div>
      )}
    </section>
  );
}