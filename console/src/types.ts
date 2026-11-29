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
  stream: "main" | "sub";
  scene: SceneKind;
  authorizedCount: number;
  fingerprint?: string;
  fingerprintVerified?: boolean;
  firstFrameMs?: number;
  lastSnapshotAt?: string;
  masked?: boolean;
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
  prevSeconds: number;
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
