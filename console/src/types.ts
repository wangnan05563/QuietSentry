export type Role = "Owner" | "Member" | "Guest";

export type DeviceState =
  | "online"
  | "offline"
  | "paused"
  | "masked"
  | "auth_expired"
  | "insecure"
  | "error";

export type SceneKind = "door" | "garage" | "yard" | "room";

/** main/sub 为固定码流；auto 由设备端主码流起手、写入过慢时单向降级。 */
export type StreamKind = "main" | "sub" | "auto";

export interface Device {
  id: number;
  name: string;
  host: string;
  port: number;
  role: Role;
  state: DeviceState;
  securityMode: "https-pinned" | "http-only";
  resolution: string;
  fps: number;
  latency: string;
  stream: StreamKind;
  scene: SceneKind;
  authorizedCount: number;
  fingerprint?: string;
  fingerprintVerified?: boolean;
  firstFrameMs?: number;
  lastSnapshotAt?: string;
  masked?: boolean;
  /** 真实 USB/局域网设备：画面来自 /api/live 拉流或 /api/snapshot，而不是本地演示场景。 */
  real?: boolean;
  /** 内置演示样例：不占 5 台纳管名额，也不进在线指标与 AI 上下文。 */
  sample?: boolean;
  previewDataUrl?: string;
  frameCached?: boolean;
  deviceMode?: string;
  stoppedReason?: string;
  thermal?: number;
  battery?: number;
  /** 画面来源：MJPEG 连续流 or 快照兜底。演示设备不设置。 */
  frameSource?: "stream" | "snapshot";
  /** 拉流任务状态（来自 Rust core 的 real-device-stream 事件）。 */
  streamState?: "connecting" | "streaming" | "reconnecting" | "failed" | "stopped";
  streamFps?: number;
  streamReason?: string;
  /** 设备 `/api/status.version` 与 `lastEventAt`（PRD §5.2 21 字段）。 */
  version?: string;
  lastEventAt?: number;
  /** 设备 `/api/status.camera` 镜头与变焦能力（与 PC 摄像头同构）。 */
  camera?: {
    running: boolean;
    lens: string;
    lenses: string[];
    canSwitch: boolean;
    zoom: number;
    zoomMin: number;
    zoomMax: number;
    zoomSupported: boolean;
    zoomSteps: number[];
  };
  /** 本机 PC 摄像头节点摘要（第 5 台「本机 · PC 摄像头」卡片）。 */
  pcCamera?: {
    nodeRunning: boolean;
    cameraRunning: boolean;
    paused: boolean;
    masked: boolean;
    watching: number;
    maxViewers: number;
    bitrateKbps: number;
    actualFps: number;
    mdnsName: string;
    httpPort: number;
    httpsPort: number;
  };
}

export type EventType = "person" | "motion" | "sound";

export interface SecurityEvent {
  id: number;
  type: EventType;
  title: string;
  deviceId: number;
  occurredAt: string;
  confidence: number;
  locked: boolean;
  read: boolean;
  clipAvailable: boolean;
  /** 可用的前片尾部秒数（只有设备确实有上一分片时才大于 0）。 */
  prevSeconds: number;
  /** 主片段内跳过多少秒再开始播（事件在分片内超过 5 秒时取事件前 5 秒）。 */
  mainStartSeconds?: number;
  /** 设备端事件在分片内的偏移，保留原始值用于核对片段口径。 */
  clipOffsetMs?: number;
  /** 设备是否真的保留了上一分片。 */
  hasPrev?: boolean;
  /** 数据来源：演示设备的事件永远留在演示侧，真机事件不与其混写。 */
  source?: "demo" | "real";
  /** 真机事件 id（设备端 Long）；用于增量去重，演示事件为空。 */
  remoteId?: number;
  /** 真机事件发生时刻（毫秒），用于跨天排序；演示事件用展示文案。 */
  occurredAtMs?: number;
}

export interface AuditEntry {
  id: number;
  at: string;
  action: string;
  result: string;
}

export interface Preferences {
  startAtLogin: boolean;
  notifications: boolean;
  cacheQuotaGb: number;
  cacheUsedGb: number;
  protectedGb?: number;
  role: Role;
}
