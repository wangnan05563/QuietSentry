/** PC 摄像头异常热恢复控制器（PRD NFR-PCM-12 / §6.6 故障注入表）。 */

export const CAMERA_RECOVERY_DEADLINE_MS = 5000;

export type CameraFaultEvent =
  | { type: "sleep_wake"; at: number }
  | { type: "usb_unplug"; at: number }
  | { type: "usb_replug"; at: number }
  | { type: "permission_revoked"; at: number }
  | { type: "permission_granted"; at: number }
  | { type: "stream_error"; at: number; reason?: string }
  | { type: "open_error"; at: number; reason?: string };

export type CameraRecoveryAction = "none" | "close" | "reopen" | "request_permission" | "wait_user";

export type CameraRecoveryPhase = "healthy" | "faulted" | "waiting_permission" | "recovering" | "recovered";

export interface RecoveryDecision {
  phase: CameraRecoveryPhase;
  action: CameraRecoveryAction;
  reason: string;
  detectedAt: number | null;
  deadlineAt: number | null;
  /** 是否在 5s 恢复窗口内。 */
  withinWindow: boolean;
  attempts: number;
  /** 任何异常路径都不抛出、不崩溃（由调用方断言）。 */
  crashed: false;
}

export interface CameraRecoveryDeps {
  /** 打开摄像头（真机上为 Rust 命令）；返回 true 表示流恢复。 */
  open: (at: number) => boolean;
  close?: (at: number) => void;
}

export function createCameraRecoveryController(deps: CameraRecoveryDeps, now: () => number = () => Date.now()) {
  let phase: CameraRecoveryPhase = "healthy";
  let detectedAt: number | null = null;
  let deadlineAt: number | null = null;
  let attempts = 0;
  let lastReason = "正常";
  let lastAction: CameraRecoveryAction = "none";

  function snapshot(at: number): RecoveryDecision {
    return {
      phase,
      action: lastAction,
      reason: lastReason,
      detectedAt,
      deadlineAt,
      withinWindow: detectedAt === null ? false : at - detectedAt <= CAMERA_RECOVERY_DEADLINE_MS,
      attempts,
      crashed: false,
    };
  }

  function startFault(at: number, reason: string, action: CameraRecoveryAction, nextPhase: CameraRecoveryPhase): RecoveryDecision {
    phase = nextPhase;
    detectedAt = at;
    deadlineAt = at + CAMERA_RECOVERY_DEADLINE_MS;
    lastReason = reason;
    lastAction = action;
    if (action === "close") {
      try {
        deps.close?.(at);
      } catch {
        // 关闭失败不抛出，仍按故障态等待恢复
      }
    }
    return snapshot(at);
  }

  function tryReopen(at: number, reason: string): RecoveryDecision {
    attempts += 1;
    lastReason = reason;
    lastAction = "reopen";
    phase = "recovering";
    let ok = false;
    try {
      ok = deps.open(at);
    } catch {
      ok = false;
    }
    if (ok) {
      phase = "recovered";
      deadlineAt = null;
      lastAction = "none";
    } else {
      phase = "faulted";
      lastReason = `${reason}；自动重开失败，保留故障态等待用户点击重试`;
      lastAction = "wait_user";
      deadlineAt = at + CAMERA_RECOVERY_DEADLINE_MS;
      detectedAt = at;
    }
    return snapshot(at);
  }

  return {
    handle(event: CameraFaultEvent): RecoveryDecision {
      const at = Number.isFinite(event?.at) ? event.at : now();
      try {
        switch (event.type) {
          case "usb_unplug":
            return startFault(at, "USB 拔出", "close", "faulted");
          case "stream_error":
            return startFault(at, `取流异常${event.reason ? `：${event.reason}` : ""}`, "close", "faulted");
          case "permission_revoked":
            return startFault(at, "摄像头权限被撤销", "request_permission", "waiting_permission");
          case "usb_replug":
            return tryReopen(at, "USB 重新插入");
          case "permission_granted":
            return tryReopen(at, "摄像头权限已授予");
          case "sleep_wake":
            return tryReopen(at, "睡眠唤醒后恢复摄像头");
          case "open_error":
            return startFault(at, `打开摄像头失败${event.reason ? `：${event.reason}` : ""}`, "close", "faulted");
          default:
            lastReason = "未知事件已忽略";
            lastAction = "none";
            return snapshot(at);
        }
      } catch {
        phase = "faulted";
        detectedAt = at;
        deadlineAt = at + CAMERA_RECOVERY_DEADLINE_MS;
        lastReason = "恢复流程内部异常已兜底";
        lastAction = "wait_user";
        return snapshot(at);
      }
    },
    /** 用户点击重试：无论当前处于故障还是等待权限，都立即重新尝试。 */
    userRetry(at: number = now()): RecoveryDecision {
      return tryReopen(at, "用户点击重试恢复");
    },
    /** 定时巡检：故障超过 5s 仍未恢复时提示用户重试（不判崩溃、不无限自动重试）。 */
    tick(at: number = now()): RecoveryDecision {
      if ((phase === "faulted" || phase === "waiting_permission") && deadlineAt !== null && at > deadlineAt) {
        lastReason = "超过 5s 恢复窗口，等待用户点击或再次热插拔";
        lastAction = "wait_user";
      }
      return snapshot(at);
    },
    isOverdue(at: number = now()): boolean {
      return phase !== "healthy" && phase !== "recovered" && deadlineAt !== null && at > deadlineAt;
    },
    snapshot(at: number = now()): RecoveryDecision {
      return snapshot(at);
    },
  };
}
