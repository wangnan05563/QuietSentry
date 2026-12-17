/** PC 摄像头设备枚举与状态管理（PRD §5.7 / NFR-PCM-12）。 */

export const CAMERA_RECOVERY_DETECT_MS = 5000;

export type CameraKind = "builtin" | "usb" | "virtual" | "unknown";
export type CameraHealth = "available" | "in_use" | "permission_denied" | "disconnected";

export interface DiscoveredCamera {
  id: string;
  label: string;
  kind?: CameraKind;
  /** 枚举时驱动/系统返回的错误（如权限被拒、被占用）。 */
  error?: "permission_denied" | "in_use";
}

export interface CameraDevice {
  id: string;
  label: string;
  kind: CameraKind;
  health: CameraHealth;
  firstSeenAt: number;
  lastSeenAt: number;
  detachedAt: number | null;
}

export interface CameraChangeSet {
  added: string[];
  removed: string[];
  changed: string[];
  recovered: string[];
  activeId: string | null;
}

export interface CameraRegistrySnapshot {
  devices: CameraDevice[];
  activeId: string | null;
  connectedCount: number;
  availableCount: number;
  lastSyncAt: number | null;
}

function normalizeKind(kind: CameraKind | undefined): CameraKind {
  return kind === "builtin" || kind === "usb" || kind === "virtual" ? kind : "unknown";
}

function healthFromError(error: DiscoveredCamera["error"], fallback: CameraHealth): CameraHealth {
  if (error === "permission_denied") return "permission_denied";
  if (error === "in_use") return "in_use";
  return fallback;
}

/**
 * 摄像头枚举注册表：
 * - 每次系统枚举结果与现有列表做差量（新增/移除/状态变化/重连恢复）；
 * - 拔出的设备保留为 disconnected 记录（detachedAt 记录拔出时刻），5s 内重新枚举到视为热恢复；
 * - 当前选中的设备被拔出或权限被拒时优先切换到下一个 available 设备，否则 activeId=null。
 */
export function createCameraRegistry() {
  const devices = new Map<string, CameraDevice>();
  let activeId: string | null = null;
  let lastSyncAt: number | null = null;
  let recoveryWindowMs = CAMERA_RECOVERY_DETECT_MS;

  function pickFallback(): string | null {
    for (const device of devices.values()) {
      if (device.health === "available") return device.id;
    }
    return null;
  }

  return {
    setRecoveryWindowMs(ms: number): void {
      recoveryWindowMs = Math.max(0, ms);
    },
    sync(discovered: DiscoveredCamera[], now: number): CameraChangeSet {
      const changes: CameraChangeSet = { added: [], removed: [], changed: [], recovered: [], activeId: null };
      const seen = new Set<string>();
      for (const item of discovered) {
        const id = String(item.id ?? "").trim();
        if (!id) continue;
        seen.add(id);
        const existing = devices.get(id);
        const label = String(item.label ?? "").trim() || `摄像头 ${id}`;
        const kind = normalizeKind(item.kind);
        if (!existing) {
          const health = healthFromError(item.error, "available");
          devices.set(id, { id, label, kind, health, firstSeenAt: now, lastSeenAt: now, detachedAt: null });
          changes.added.push(id);
          continue;
        }
        const nextHealth = healthFromError(item.error, "available");
        const wasDetached = existing.health === "disconnected";
        const withinWindow = existing.detachedAt !== null && now - existing.detachedAt <= recoveryWindowMs;
        const changed = existing.health !== nextHealth || existing.label !== label || existing.kind !== kind;
        existing.label = label;
        existing.kind = kind;
        existing.health = nextHealth;
        existing.lastSeenAt = now;
        if (wasDetached && withinWindow && nextHealth === "available") {
          existing.detachedAt = null;
          changes.recovered.push(id);
        } else if (wasDetached && nextHealth !== "disconnected") {
          existing.detachedAt = null;
          if (nextHealth === "available" && !changes.recovered.includes(id)) changes.recovered.push(id);
        }
        if (changed) changes.changed.push(id);
      }
      for (const [id, device] of devices) {
        if (seen.has(id)) continue;
        if (device.health !== "disconnected") {
          device.health = "disconnected";
          device.detachedAt = now;
          changes.changed.push(id);
        }
      }
      if (activeId && devices.get(activeId)?.health !== "available") {
        const fallback = pickFallback();
        if (fallback !== activeId) {
          activeId = fallback;
          changes.changed.push("activeId");
        }
      } else if (!activeId) {
        activeId = pickFallback();
        if (activeId) changes.changed.push("activeId");
      }
      changes.activeId = activeId;
      lastSyncAt = now;
      return changes;
    },
    select(id: string | null): boolean {
      if (id === null) {
        activeId = null;
        return true;
      }
      const device = devices.get(id);
      if (!device || device.health !== "available") return false;
      activeId = id;
      return true;
    },
    /** 睡眠唤醒/USB 重插/权限变更后的显式恢复入口：重置断开设备并返回可尝试列表。 */
    requestRecovery(): string[] {
      const candidates: string[] = [];
      for (const device of devices.values()) {
        if (device.health === "disconnected") {
          device.detachedAt = null;
          candidates.push(device.id);
        } else if (device.health === "permission_denied" || device.health === "in_use") {
          candidates.push(device.id);
        }
      }
      return candidates;
    },
    get(id: string): CameraDevice | undefined {
      const device = devices.get(id);
      return device ? { ...device } : undefined;
    },
    getActiveId(): string | null {
      return activeId;
    },
    snapshot(): CameraRegistrySnapshot {
      const list = [...devices.values()].map((device) => ({ ...device }));
      return {
        devices: list,
        activeId,
        connectedCount: list.filter((device) => device.health !== "disconnected").length,
        availableCount: list.filter((device) => device.health === "available").length,
        lastSyncAt,
      };
    },
    clear(): void {
      devices.clear();
      activeId = null;
      lastSyncAt = null;
    },
  };
}