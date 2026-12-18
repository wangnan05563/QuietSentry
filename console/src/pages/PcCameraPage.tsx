import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  Copy,
  EyeOff,
  FlipHorizontal,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from "lucide-react";
import { makeLog, type ConnectionLogStore } from "../pcMonitor";
import {
  cachePreviewFrame,
  pcFrameVault,
  performMonitorAction,
  registerPcResource,
  releasePcResources,
} from "../monitor/runtimeBridge";
import {
  clearPcCameraGrants,
  disablePcCamera,
  enablePcCamera,
  getPcCameraNodeStatus,
  getPcCameraStatus,
  hasTauriCameraRuntime,
  listPcCameras,
  onPcCameraPreview,
  prewarmPcCamera,
  readPcCameraNodeLogs,
  refreshPcCameraPairCode,
  setPcCameraMasked,
  setPcCameraMirror,
  setPcCameraPaused,
  setPcCameraZoom,
  startPcCameraNode,
  stopPcCameraNode,
  type CameraDeviceInfo,
  type CameraError,
  type CameraNodeLog,
  type CameraPreviewEvent,
  type PcCameraNodeStatus,
  type PcCameraStatus,
} from "../monitor/pcCamera";

export interface PcCameraPageProps {
  logStore: ConnectionLogStore;
  onAudit?: (action: string, detail?: string) => void;
  onToast?: (message: string) => void;
}

const CAMERA_ERROR_COPY: Record<string, string> = {
  E_CAM_NOT_FOUND: "未检测到可用摄像头，请检查连接与设备管理器。",
  E_CAM_BUSY: "摄像头正被其他应用占用，请关闭占用后重试。",
  E_CAM_DENIED: "系统未允许访问摄像头，请在 Windows 隐私设置中开启。",
  E_CAM_UNSUPPORTED: "当前摄像头不支持所需采集格式，请更换设备。",
  E_CAM_READ_FAILED: "摄像头取帧失败，请重新检测或重新插拔。",
  E_CAM_DISCONNECTED: "摄像头已断开，请检查连接后重新检测。",
  E_CAM_PAUSED: "采集已暂停，请在本机恢复采集。",
  E_CAM_INTERNAL: "PC 摄像头运行时出现内部错误，请重新检测。",
};

function normalizeError(error: unknown): CameraError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const item = error as CameraError;
    return { code: String(item.code || "E_CAM_INTERNAL"), message: String(item.message || "摄像头操作失败") };
  }
  const text = error instanceof Error ? error.message : String(error ?? "摄像头操作失败");
  const match = /^(E_[A-Z0-9_]+)\s*[:：]?\s*(.*)$/.exec(text.trim());
  if (match) return { code: match[1], message: match[2] || CAMERA_ERROR_COPY[match[1]] || text };
  return { code: "E_CAM_INTERNAL", message: text };
}

function formatPairCode(code: string): string {
  const digits = code.replace(/\D/g, "").slice(0, 6);
  return digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** 与 Demo 一致的示意二维码：稳定点阵 + 三个定位角，仅呈现界面形态，不可扫码。 */
function drawSchematicQr(canvas: HTMLCanvasElement, payload: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const n = 25;
  const cell = canvas.width / n;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111111";
  const finder = (cx: number, cy: number) => {
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const edge = x === 0 || x === 6 || y === 0 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        if (edge || core) ctx.fillRect((cx + x) * cell, (cy + y) * cell, cell, cell);
      }
    }
  };
  finder(0, 0);
  finder(n - 7, 0);
  finder(0, n - 7);
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  for (let row = 0; row < n; row += 1) {
    for (let col = 0; col < n; col += 1) {
      if (col < 8 && row < 8) continue;
      if (col >= n - 8 && row < 8) continue;
      if (col < 8 && row >= n - 8) continue;
      hash ^= hash << 13;
      hash >>>= 0;
      hash ^= hash >>> 17;
      hash ^= hash << 5;
      hash >>>= 0;
      if ((hash & 1) === 1 && col !== 6 && row !== 6) {
        ctx.fillRect(col * cell, row * cell, cell, cell);
      }
    }
  }
}

export function PcCameraPage({ logStore, onAudit, onToast }: PcCameraPageProps) {
  const runtime = hasTauriCameraRuntime();
  const [cameras, setCameras] = useState<CameraDeviceInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined);
  const [camera, setCamera] = useState<PcCameraStatus | null>(null);
  const [node, setNode] = useState<PcCameraNodeStatus | null>(null);
  const [nodeLogs, setNodeLogs] = useState<CameraNodeLog[]>([]);
  const [preview, setPreview] = useState<CameraPreviewEvent | null>(null);
  const [error, setError] = useState<CameraError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<string | null>(null);
  const qrRef = useRef<HTMLCanvasElement | null>(null);

  const log = useCallback(
    (level: "INFO" | "WARN" | "ERROR", code: string, message: string) => {
      logStore.add(makeLog("pc-camera", level, "CAMERA", code, message, Date.now()));
    },
    [logStore],
  );

  const refresh = useCallback(async () => {
    if (!runtime) return;
    try {
      const [cameraStatus, nodeStatus, logs] = await Promise.all([
        getPcCameraStatus(),
        getPcCameraNodeStatus(),
        readPcCameraNodeLogs(30),
      ]);
      if (cameraStatus) setCamera(cameraStatus);
      if (nodeStatus) setNode(nodeStatus);
      setNodeLogs(logs);
      if (cameraStatus?.lastError) {
        setError(cameraStatus.lastError);
      }
    } catch (err) {
      setError(normalizeError(err));
    }
  }, [runtime]);

  const detectDevices = useCallback(async () => {
    if (!runtime) return;
    try {
      const list = await listPcCameras();
      setCameras(list);
      setSelectedIndex((current) => {
        if (current != null && list.some((item) => item.index === current)) return current;
        return list.find((item) => item.available)?.index ?? list[0]?.index;
      });
    } catch (err) {
      setError(normalizeError(err));
    }
  }, [runtime]);

  useEffect(() => {
    if (!runtime || selectedIndex == null) return;
    // 进入页面即预热句柄（不取流、指示灯不亮），把 Media Foundation 初始化成本挪出首帧路径。
    void prewarmPcCamera(selectedIndex).catch(() => undefined);
  }, [runtime, selectedIndex]);

  useEffect(() => {
    if (!runtime) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void detectDevices();
    void refresh();
    void onPcCameraPreview((frame) => {
      if (cancelled) return;
      // 预览帧只进入仅内存帧仓（≤4 帧），不落盘、不写日志。
      cachePreviewFrame({ jpegBase64: frame.jpegBase64, width: frame.width, height: frame.height, capturedAt: Date.now() });
      setPreview(frame);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void refresh();
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unlisten?.();
      // 关闭页面时按固定顺序（观看连接→相机句柄→监听端口→mDNS）在 1s 内释放资源（NFR-PCM-11）。
      pcFrameVault.clear();
      void releasePcResources("console_exit")
        .then((report) => {
          if (report.released.length === 0) {
            void disablePcCamera().catch(() => undefined);
            void stopPcCameraNode().catch(() => undefined);
          }
        })
        .catch(() => {
          void disablePcCamera().catch(() => undefined);
          void stopPcCameraNode().catch(() => undefined);
        });
    };
  }, [runtime, detectDevices, refresh]);

  const payload = node?.qrPayload ?? "";
  useEffect(() => {
    if (!qrRef.current) return;
    drawSchematicQr(qrRef.current, payload || "quietsentry://pair");
  }, [payload]);

  const runAction = useCallback(
    async (label: string, action: () => Promise<void>, okCode?: string, okMessage?: string) => {
      if (busy) return;
      setBusy(label);
      setError(null);
      try {
        await action();
        if (okCode && okMessage) log("INFO", okCode, okMessage);
        await refresh();
      } catch (err) {
        const normalized = normalizeError(err);
        setError(normalized);
        log("ERROR", normalized.code, `${label}失败：${normalized.message}`);
      } finally {
        setBusy(null);
      }
    },
    [busy, log, refresh],
  );

  const cameraRunning = Boolean(camera?.running);
  const cameraPaused = Boolean(camera?.paused);
  const cameraMasked = Boolean(camera?.masked);
  const nodeRunning = Boolean(node?.nodeRunning);
  const pairExpired = Boolean(node && node.pairCodeExpiresAt > 0 && node.pairCodeExpiresAt <= now);
  const pairLeftMs = node ? Math.max(0, node.pairCodeExpiresAt - now) : 0;
  const httpsUrl = useMemo(() => {
    if (!node) return "";
    const host = node.localIp || "127.0.0.1";
    return `https://${host}:${node.httpsPort}`;
  }, [node]);

  const toggleCamera = () =>
    void runAction(
      cameraRunning ? "关闭摄像头" : "开启摄像头",
      async () => {
        const permission = performMonitorAction("local", cameraRunning ? "pause" : "resume_capture", "toggleCamera");
        if (!permission.allowed) throw new Error("E_AUTH_DENIED：当前操作仅本机可执行");
        if (cameraRunning) {
          const report = await releasePcResources("camera_off");
          setPreview(null);
          if (!report.withinDeadline) log("WARN", "E_CAM_RELEASE_TIMEOUT", `摄像头释放超出 1s 预算（${Math.round(report.elapsedMs)}ms）`);
        } else {
          const status = await enablePcCamera(selectedIndex);
          registerPcResource({
            kind: "camera",
            id: "pc-camera",
            close: async () => {
              await disablePcCamera();
              setPreview(null);
            },
          });
          setCamera(status);
          setSelectedIndex(status.deviceId ? cameras.find((item) => item.id === status.deviceId)?.index ?? selectedIndex : selectedIndex);
        }
      },
      cameraRunning ? "E_CAM_STOPPED" : "E_CAM_STARTED",
      cameraRunning ? "本机摄像头已关闭并释放" : `本机摄像头已开启${camera?.deviceName ? `（${camera.deviceName}）` : ""}`,
    );

  const toggleNode = () =>
    void runAction(
      nodeRunning ? "停止节点" : "启动节点",
      async () => {
        const permission = performMonitorAction("local", nodeRunning ? "stop_node" : "start_node", "toggleNode");
        if (!permission.allowed) throw new Error("E_AUTH_DENIED：当前操作仅本机可执行");
        if (nodeRunning) {
          const report = await releasePcResources("node_stop");
          if (!report.withinDeadline) log("WARN", "E_CAM_RELEASE_TIMEOUT", `节点释放超出 1s 预算（${Math.round(report.elapsedMs)}ms）`);
          log("INFO", "E_CAM_NODE_STOPPED", `PC 摄像头节点已停止（释放 ${report.released.length} 个资源，耗时 ${Math.round(report.elapsedMs)}ms）`);
        } else {
          const status = await startPcCameraNode();
          for (const kind of ["httpListener", "httpsListener", "mdns"] as const) {
            registerPcResource({ kind, id: `pc-node-${kind}`, close: async () => { await stopPcCameraNode(); } });
          }
          setNode(status);
          log("INFO", "E_CAM_NODE_STARTED", `PC 摄像头节点已启动：HTTP ${status.httpPort} / HTTPS ${status.httpsPort}`);
        }
      },
      nodeRunning ? "E_CAM_NODE_STOPPED" : "E_CAM_NODE_STARTED",
      nodeRunning ? "PC 摄像头节点已停止，端口与 mDNS 已释放" : "PC 摄像头节点已启动，等待安卓/PC 观看端接入",
    );

  const copyValue = (value: string, title: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value);
    setCopied(title);
    window.setTimeout(() => setCopied((current) => (current === title ? null : current)), 1500);
    onToast?.(`已复制${title}`);
    onAudit?.("复制 PC 摄像头信息", title);
  };

  const errorHelp = error ? CAMERA_ERROR_COPY[error.code] ?? error.message : "";

  return (
    <section className="pcc" aria-label="PC 摄像头">
      {!runtime && (
        <div className="pcc-banner panel" role="status">
          <ShieldCheck size={16} aria-hidden="true" />
          <span>当前不在桌面端运行时中：本机摄像头与节点服务仅在 QuietSentry Console 桌面应用内可用。</span>
        </div>
      )}
      <div className="pcc-grid">
        <div className="panel pcc-stage-panel">
          <div className="panel-head">
            <div>
              <h2>本机摄像头画面</h2>
              <p className="hint">本机通道 · 不经局域网回环</p>
            </div>
            <div className="pcc-badges">
              <span className={`badge ${cameraRunning ? (cameraPaused ? "badge warn" : "badge ok") : "badge off"}`}>
                {cameraRunning ? (cameraPaused ? "已暂停" : cameraMasked ? "遮罩中" : "采集中") : "未开启"}
              </span>
              <span className="badge tone-muted">{camera?.deviceName ?? "等待设备"}</span>
            </div>
          </div>
          <div className="pcc-stage">
            {cameraRunning && preview && !cameraPaused ? (
              <img
                className="pcc-preview"
                src={`data:image/jpeg;base64,${preview.jpegBase64}`}
                alt="本机 PC 摄像头实时预览"
                style={{ transform: `translateZ(0) scaleX(${camera?.mirror ? -1 : 1})` }}
              />
            ) : (
              <div className="pcc-blank">
                <Camera size={30} aria-hidden="true" />
                <strong>{cameraRunning ? (cameraPaused ? "采集已暂停" : "等待首帧") : "摄像头未开启"}</strong>
                <span>
                  {cameraRunning
                    ? cameraPaused
                      ? "点击「恢复采集」继续本机预览与远程拉流"
                      : "正在启动摄像头，请稍候"
                    : "点击下方「开启摄像头」开始本机预览"}
                </span>
              </div>
            )}
            {cameraRunning && cameraMasked && !cameraPaused && (
              <div className="pcc-mask" aria-label="隐私遮罩生效中">
                <EyeOff size={24} aria-hidden="true" /> 隐私遮罩中
              </div>
            )}
            <div className="pcc-overlay pcc-overlay-top">
              <span>
                {cameraRunning ? (cameraPaused ? "● 已暂停" : "● 采集中") : "○ 未开启"} · 主码流 {camera?.width ?? 0}×{camera?.height ?? 0}
              </span>
              <span>
                {preview?.width ?? camera?.width ?? 0}×{preview?.height ?? camera?.height ?? 0} · {preview?.fps ?? camera?.actualFps ?? 0} fps ·{" "}
                {preview?.bitrateKbps ?? camera?.bitrateKbps ?? 0} kbps
              </span>
            </div>
            <div className="pcc-overlay pcc-overlay-bottom">远程观看端经 HTTPS /api/live 拉流；本机预览不出网</div>
          </div>

          {error && (
            <div className="pcc-alert" role="alert">
              <div>
                <strong>{error.code}</strong>
                <span>{errorHelp}</span>
              </div>
              <button
                type="button"
                className="btn secondary"
                onClick={() =>
                  void runAction("重新检测", async () => {
                    await detectDevices();
                    await refresh();
                    log("INFO", "E_CAM_REDETECT", "已重新检测本机摄像头与节点状态");
                  })
                }
              >
                <RefreshCw size={14} aria-hidden="true" /> 重新检测
              </button>
            </div>
          )}

          <div className="pcc-controls">
            <button type="button" className="btn primary" disabled={!runtime || busy != null} onClick={toggleCamera}>
              {cameraRunning ? "关闭摄像头" : "开启摄像头"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={!runtime || !cameraRunning || busy != null}
              onClick={() =>
                void runAction(
                  cameraPaused ? "恢复采集" : "暂停采集",
                  async () => {
                    await setPcCameraPaused(!cameraPaused);
                  },
                  cameraPaused ? "E_CAM_RESUMED" : "E_CAM_PAUSED",
                  cameraPaused ? "本机已恢复采集" : "本机已暂停采集（远程端收到 409/EOF）",
                )
              }
            >
              {cameraPaused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
              {cameraPaused ? "恢复采集" : "暂停采集"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={!runtime || !cameraRunning || busy != null}
              onClick={() =>
                void runAction(
                  cameraMasked ? "解除遮罩" : "开启隐私遮罩",
                  async () => {
                    await setPcCameraMasked(!cameraMasked);
                  },
                  cameraMasked ? "E_CAM_MASK_OFF" : "E_CAM_MASK_ON",
                  cameraMasked ? "已解除隐私遮罩" : "隐私遮罩已开启，远程输出黑帧不断流",
                )
              }
            >
              <EyeOff size={14} aria-hidden="true" /> {cameraMasked ? "解除遮罩" : "隐私遮罩"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={!runtime || !cameraRunning || busy != null}
              aria-pressed={Boolean(camera?.mirror)}
              onClick={() =>
                void runAction(
                  camera?.mirror ? "关闭镜像预览" : "开启镜像预览",
                  async () => {
                    await setPcCameraMirror(!camera?.mirror);
                  },
                  "E_CAM_MIRROR",
                  camera?.mirror ? "已关闭镜像预览" : "已开启镜像预览",
                )
              }
            >
              <FlipHorizontal size={14} aria-hidden="true" /> 镜像预览
            </button>
            <label className="pcc-device-select">
              <span>设备</span>
              <select
                aria-label="选择本机摄像头"
                value={selectedIndex ?? ""}
                disabled={!runtime || cameraRunning}
                onChange={(event) => setSelectedIndex(Number(event.target.value))}
              >
                {cameras.length === 0 && <option value="">未检测到摄像头</option>}
                {cameras.map((item) => (
                  <option key={item.id} value={item.index}>
                    {item.name}（{item.lens}）
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn ghost" disabled={!runtime} onClick={() => void detectDevices()}>
              <RefreshCw size={14} aria-hidden="true" /> 重新检测
            </button>
            <div className="pcc-zoom">
              <label htmlFor="pccZoom">
                数字变焦 <strong>{(camera?.zoom ?? 1).toFixed(1)}×</strong>
              </label>
              <input
                id="pccZoom"
                type="range"
                min={1}
                max={4}
                step={0.5}
                value={camera?.zoom ?? 1}
                disabled={!runtime || !cameraRunning}
                aria-label="数字变焦倍数"
                onChange={(event) => {
                  const zoom = Number(event.target.value);
                  void runAction("调整数字变焦", async () => {
                    await setPcCameraZoom(zoom);
                  });
                }}
              />
            </div>
          </div>

          <dl className="pcc-meta-grid">
            <div><dt>设备</dt><dd>{camera?.deviceName ?? "—"}</dd></div>
            <div><dt>分辨率</dt><dd>{camera ? `${camera.width}×${camera.height}` : "—"}</dd></div>
            <div><dt>目标 / 实际帧率</dt><dd>{camera ? `${camera.targetFps} / ${camera.actualFps} fps` : "—"}</dd></div>
            <div><dt>码率</dt><dd>{camera ? `${camera.bitrateKbps} kbps` : "—"}</dd></div>
            <div><dt>供电方式</dt><dd>{camera?.powerSource ?? "—"}</dd></div>
            <div><dt>镜头 / 音频</dt><dd>{camera ? `${camera.lens} / ${camera.audio ? "开" : "关"}` : "—"}</dd></div>
          </dl>
        </div>

        <div className="panel pcc-node-panel">
          <div className="panel-head">
            <h2>PC 摄像头节点</h2>
            <span className={`badge ${nodeRunning ? "badge ok" : "badge off"}`}>{nodeRunning ? "节点运行中" : "节点已停止"}</span>
          </div>
          <dl className="pcc-node-grid">
            <div><dt>HTTP 端口</dt><dd>{node?.httpPort ?? "—"}</dd></div>
            <div><dt>HTTPS 端口</dt><dd>{node?.httpsPort ?? "—"}</dd></div>
            <div><dt>监听地址</dt><dd>{node ? `${node.localIp || "127.0.0.1"}:${node.httpsPort}` : "—"}</dd></div>
            <div><dt>mDNS 广播</dt><dd>{node?.mdnsName ?? "—"}（{node?.mdnsRegistered ? "已注册" : "未注册"}）</dd></div>
            <div><dt>端口复用</dt><dd>{node?.portChanged ? "已切换空闲端口" : "沿用上次端口"}</dd></div>
            <div><dt>NAT 穿透</dt><dd>{node?.natTraversal ?? "disabled"}（UPnP {node?.upnpEnabled ? "开" : "关"}）</dd></div>
            <div className="pcc-span-2"><dt>配对身份指纹</dt><dd className="pcc-mono">{node?.identityFingerprint ?? "—"}</dd></div>
            <div className="pcc-span-2"><dt>TLS 证书指纹</dt><dd className="pcc-mono">{node?.tlsFingerprint ?? "—"}</dd></div>
            {node?.unavailableReason && (
              <div className="pcc-span-2"><dt>节点不可用原因</dt><dd>{node.unavailableReason}</dd></div>
            )}
            {node?.lastError && (
              <div className="pcc-span-2"><dt>最近错误</dt><dd>{node.lastError}</dd></div>
            )}
          </dl>

          <div className="pcc-pair-row">
            <div>
              <span className="hint">6 位配对码（仅本机显示 · 5 分钟有效）</span>
              <div className="pcc-pair-code">{node?.pairCode ? formatPairCode(node.pairCode) : "— — —"}</div>
              <span className="hint">
                {!nodeRunning
                  ? "启动节点后生成配对码"
                  : pairExpired
                    ? "配对码已过期，请刷新"
                    : node?.pairCode
                      ? `剩余 ${formatCountdown(pairLeftMs)}`
                      : "等待刷新配对码"}
              </span>
              {node && node.pairFailStreak > 0 && (
                <span className="hint pcc-warn-text">连续失败 {node.pairFailStreak}/5{node.pairLockedUntil > now ? `，冷却 ${Math.ceil((node.pairLockedUntil - now) / 1000)}s` : ""}</span>
              )}
            </div>
            <div className="pcc-qr">
              <canvas ref={qrRef} width={132} height={132} aria-label="扫码配对二维码（示意）" />
              <span className="hint">扫码配对（示意）</span>
            </div>
            <button
              type="button"
              className="btn"
              disabled={!runtime || !nodeRunning || busy != null}
              onClick={() =>
                void runAction(
                  "刷新配对码",
                  async () => {
                    const status = await refreshPcCameraPairCode();
                    setNode(status);
                  },
                  "E_CAM_PAIR_CODE",
                  "本机已刷新 6 位配对码",
                )
              }
            >
              <RefreshCw size={14} aria-hidden="true" /> 刷新配对码
            </button>
          </div>
          <code className="pcc-qr-payload" aria-label="二维码内容">
            {node?.qrPayload || "启动节点后生成 quietsentry://pair 配对链接"}
          </code>
          <div className="pcc-node-actions">
            <button type="button" className="btn primary" disabled={!runtime || busy != null} onClick={toggleNode}>
              {nodeRunning ? "停止节点" : "启动节点"}
            </button>
            <button type="button" className="btn" disabled={!httpsUrl} onClick={() => copyValue(httpsUrl, "接入地址")}>
              {copied === "接入地址" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} 复制接入地址
            </button>
            <button type="button" className="btn" disabled={!node?.qrPayload} onClick={() => copyValue(node?.qrPayload ?? "", "配对链接")}>
              {copied === "配对链接" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} 复制配对链接
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!runtime || !nodeRunning || (node?.grants ?? 0) === 0 || busy != null}
              onClick={() =>
                void runAction(
                  "撤销全部授权",
                  async () => {
                    const status = await clearPcCameraGrants();
                    setNode(status);
                  },
                  "E_CAM_PAIR_REVOKED",
                  "本机已撤销全部观看端授权",
                )
              }
            >
              <Trash2 size={14} aria-hidden="true" /> 撤销全部授权
            </button>
          </div>
          <p className="hint">
            PC 节点默认关闭，需本机手动启动；不自动开放防火墙，不启用 UPnP/NAT 穿透。已授权 {node?.grants ?? 0} 个观看端身份。
          </p>
        </div>
      </div>

      <div className="pcc-grid pcc-grid-second">
        <div className="panel">
          <div className="panel-head">
            <h2>
              正在观看（<span>{node?.watching ?? 0}</span> / {node?.maxViewers ?? 5}）
            </h2>
            <span className="hint">安卓与 PC 观看端共用同一套相机端 API</span>
          </div>
          {node && node.viewers.length > 0 ? (
            <ul className="pcc-viewer-list">
              {node.viewers.map((viewer) => (
                <li key={viewer.id}>
                  <div>
                    <strong>{viewer.name}</strong>
                    <span className="hint">
                      {viewer.platform} · {viewer.role} · RTT {viewer.rttMs} ms · {viewer.bitrateKbps} kbps · 变焦 {(viewer.zoom ?? 1).toFixed(1)}×
                    </span>
                  </div>
                  <span className="pcc-mono">{new Date(viewer.connectedAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pcc-empty">暂无观看端接入；节点启动后由安卓或 PC 扫码/输入配对码接入。</p>
          )}
          <div className="pcc-log-mini" aria-label="节点接入与断开记录">
            {nodeLogs.length === 0 ? (
              <span className="hint">暂无节点接入/断开记录。</span>
            ) : (
              nodeLogs
                .slice(-8)
                .reverse()
                .map((item) => (
                  <div key={item.id}>
                    <span>{new Date(item.t).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                    <span>{item.level}</span>
                    <span>{item.code}</span>
                    <span>{item.message}</span>
                  </div>
                ))
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>远程接入说明</h2>
            <span className="hint">安卓与 PC 均可接入，最多 5 路并发观看</span>
          </div>
          <div className="pcc-access">
            <div>
              <h3><Smartphone size={15} aria-hidden="true" /> 安卓观看端</h3>
              <ol>
                <li>手机与电脑连接同一 Wi-Fi。</li>
                <li>自动发现「{node?.mdnsName ?? "QuietSentry-…"}」，或扫码/手动输入 {httpsUrl || "https://<本机IP>:8443"}。</li>
                <li>核对配对身份指纹与 TLS 证书指纹后，输入 6 位配对码。</li>
                <li>进入实时观看，可切码流、快照与数字变焦。</li>
              </ol>
            </div>
            <div>
              <h3><Monitor size={15} aria-hidden="true" /> PC 观看端</h3>
              <ol>
                <li>在另一台 PC 的「设备管理 → 添加设备」等待 mDNS 发现，或手动填写地址。</li>
                <li>输入配对码并核对证书指纹；首个配对端为 Owner，后续为 Member。</li>
                <li>远程仅支持数字变焦与暂停（仅 Owner）；恢复采集、解除遮罩、启停节点仅本机可操作。</li>
                <li>满 5 路后新观看端返回 429 too_many_viewers。</li>
              </ol>
            </div>
          </div>
          <p className="hint pcc-security-note">
            <ShieldCheck size={14} aria-hidden="true" /> 配对身份指纹与 TLS 证书指纹分开展示；二维码为界面示意，扫码以配对链接为准。
          </p>
          <div className="pcc-node-state">
            <Wifi size={14} aria-hidden="true" /> {nodeRunning ? `节点在线 · ${node?.localIp || "127.0.0.1"}:${node?.httpsPort}` : "节点未启动"}
          </div>
        </div>
      </div>
    </section>
  );
}