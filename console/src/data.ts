import type { Device, SecurityEvent } from "./types";

export const initialDevices: Device[] = [
  {
    id: 1,
    name: "前门",
    host: "192.168.1.42",
    port: 8443,
    role: "Owner",
    state: "online",
    securityMode: "https-pinned",
    resolution: "640×480",
    fps: 15,
    latency: "0.8 s",
    stream: "sub",
    scene: "door",
    authorizedCount: 2,
  },
  {
    id: 2,
    name: "车库",
    host: "192.168.1.43",
    port: 8443,
    role: "Owner",
    state: "online",
    securityMode: "https-pinned",
    resolution: "640×480",
    fps: 15,
    latency: "1.1 s",
    stream: "sub",
    scene: "garage",
    authorizedCount: 2,
  },
  {
    id: 3,
    name: "后院",
    host: "192.168.1.44",
    port: 8443,
    role: "Member",
    state: "online",
    securityMode: "https-pinned",
    resolution: "640×480",
    fps: 15,
    latency: "0.9 s",
    stream: "sub",
    scene: "yard",
    authorizedCount: 3,
  },
  {
    id: 4,
    name: "客厅",
    host: "192.168.1.45",
    port: 8443,
    role: "Owner",
    state: "offline",
    securityMode: "https-pinned",
    resolution: "640×480",
    fps: 0,
    latency: "离线",
    stream: "sub",
    scene: "room",
    authorizedCount: 1,
    lastSnapshotAt: "今天 13:54:12",
  },
];

export const initialEvents: SecurityEvent[] = [
  {
    id: 101,
    type: "person",
    title: "前门检测到人形",
    deviceId: 1,
    occurredAt: "今天 14:32:18",
    confidence: 96,
    locked: false,
    read: false,
    clipAvailable: true,
    prevSeconds: 5,
  },
  {
    id: 102,
    type: "motion",
    title: "车库检测到移动",
    deviceId: 2,
    occurredAt: "今天 14:18:42",
    confidence: 88,
    locked: true,
    read: false,
    clipAvailable: true,
    prevSeconds: 1.8,
  },
  {
    id: 103,
    type: "sound",
    title: "客厅检测到异常声音",
    deviceId: 4,
    occurredAt: "今天 13:56:07",
    confidence: 81,
    locked: false,
    read: true,
    clipAvailable: false,
    prevSeconds: 0,
  },
];

export const sceneLabels: Record<string, string> = {
  door: "前门",
  garage: "车库",
  yard: "后院",
  room: "客厅",
};

export const eventTypeLabels: Record<string, string> = {
  person: "人形",
  motion: "移动",
  sound: "声音",
};

export const roleLabels = {
  Owner: "所有者",
  Member: "成员",
  Guest: "访客",
} as const;

export const stateLabels = {
  online: "在线",
  offline: "离线",
  paused: "已暂停",
  masked: "隐私遮罩",
  auth_expired: "授权失效",
  insecure: "不安全",
  error: "连接异常",
} as const;
