import { CERT_FINGERPRINT_LENGTH } from "./config";

export type FuseTripReason = "fingerprint_changed" | "unauthorized";

export interface FuseObservation {
  status: "ok" | "unauthorized" | "fingerprint_changed";
  /** 设备当前返回的证书指纹（可带冒号/空格/大小写差异）。 */
  fingerprint?: string;
}

export interface FuseDecision {
  tripped: boolean;
  action: "continue" | "stop";
  reason: FuseTripReason | null;
  clearSensitiveState: boolean;
  /** 熔断后绝不自动重试，必须用户重新配对。 */
  autoRetry: false;
  latched: boolean;
}

/** 界面敏感状态清理出口：断连/熔断时立即清空帧、快照、推流地址与设备敏感详情。 */
export interface SensitiveStateSink {
  clearFrames(): void;
  clearSnapshots(): void;
  clearStreamUrls(): void;
  clearDeviceDetail(): void;
}

export function normalizeFingerprint(value: string): string {
  return value.replace(/[:\s-]/g, "").toLowerCase();
}

export function isValidFingerprint(value: string): boolean {
  return new RegExp(`^[0-9a-f]{${CERT_FINGERPRINT_LENGTH}}$`).test(normalizeFingerprint(value));
}

/**
 * 指纹变更/401 熔断器（PRD NFR-PCM-S5 / F-21）：
 * - 固定 pin 与设备实际指纹不一致（或设备上报 fingerprint_changed）→ 立即熔断停连；
 * - 401 未授权 → 立即熔断停连；
 * - 熔断后进入锁存态，后续 ok 观测不会恢复、不会自动重试，仅用户显式重新配对并更新 pin 后可解除。
 */
export function createFingerprintFuse(pinnedFingerprint: string) {
  let pinned = normalizeFingerprint(pinnedFingerprint);
  if (!isValidFingerprint(pinned)) {
    throw new Error("固定指纹必须是 64 位十六进制");
  }
  let latched = false;
  let reason: FuseTripReason | null = null;

  function decision(): FuseDecision {
    return {
      tripped: latched,
      action: latched ? "stop" : "continue",
      reason,
      clearSensitiveState: latched,
      autoRetry: false,
      latched,
    };
  }

  function trip(nextReason: FuseTripReason): FuseDecision {
    latched = true;
    reason = nextReason;
    return decision();
  }

  return {
    observe(observation: FuseObservation): FuseDecision {
      if (latched) return decision();
      if (observation.status === "fingerprint_changed") return trip("fingerprint_changed");
      if (observation.fingerprint !== undefined && normalizeFingerprint(observation.fingerprint) !== pinned) {
        return trip("fingerprint_changed");
      }
      if (observation.status === "unauthorized") return trip("unauthorized");
      return decision();
    },
    isLatched(): boolean {
      return latched;
    },
    getReason(): FuseTripReason | null {
      return reason;
    },
    snapshot(): FuseDecision {
      return decision();
    },
    /** 立即清除界面敏感状态，返回已清理的通道名。 */
    clearSensitiveState(sink: SensitiveStateSink): string[] {
      const cleared: string[] = [];
      sink.clearFrames();
      cleared.push("frames");
      sink.clearSnapshots();
      cleared.push("snapshots");
      sink.clearStreamUrls();
      cleared.push("stream-urls");
      sink.clearDeviceDetail();
      cleared.push("device-detail");
      return cleared;
    },
    /** 仅用户显式重新配对并确认新指纹后调用。 */
    resetAfterRepair(newPinnedFingerprint: string): FuseDecision {
      const next = normalizeFingerprint(newPinnedFingerprint);
      if (!isValidFingerprint(next)) {
        throw new Error("重新配对必须提供完整 64 位十六进制指纹");
      }
      pinned = next;
      latched = false;
      reason = null;
      return decision();
    },
  };
}