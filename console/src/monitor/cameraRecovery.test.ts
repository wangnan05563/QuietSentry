import { describe, expect, it } from "vitest";
import { CAMERA_RECOVERY_DEADLINE_MS, createCameraRecoveryController, type CameraFaultEvent } from "./cameraRecovery";

function makeController(opts: { openOk?: boolean; throwOnOpen?: boolean } = {}) {
  let openResult = opts.openOk ?? true;
  let closed = 0;
  let opens = 0;
  const controller = createCameraRecoveryController({
    open: () => {
      opens += 1;
      if (opts.throwOnOpen) throw new Error("driver crashed");
      return openResult;
    },
    close: () => {
      closed += 1;
    },
  });
  return {
    controller,
    setOpenResult: (value: boolean) => (openResult = value),
    stats: () => ({ closed, opens }),
  };
}

describe("摄像头异常热恢复（NFR-PCM-12 / §6.6）", () => {
  it("USB 拔出：立即关闭并进入故障态，5s 内重插自动重开恢复", () => {
    const { controller, stats } = makeController();
    const unplugged = controller.handle({ type: "usb_unplug", at: 1000 });
    expect(unplugged).toMatchObject({ phase: "faulted", action: "close", detectedAt: 1000, deadlineAt: 1000 + CAMERA_RECOVERY_DEADLINE_MS });
    expect(stats().closed).toBe(1);
    const replugged = controller.handle({ type: "usb_replug", at: 2500 });
    expect(replugged.phase).toBe("recovered");
    expect(replugged.attempts).toBe(1);
    expect(stats().opens).toBe(1);
    expect(controller.isOverdue(2500)).toBe(false);
  });

  it("睡眠唤醒自动重开；打开失败则保留故障态等待用户点击，不崩溃", () => {
    const { controller, setOpenResult, stats } = makeController({ openOk: false });
    const wake = controller.handle({ type: "sleep_wake", at: 5000 });
    expect(wake).toMatchObject({ phase: "faulted", action: "wait_user", crashed: false });
    expect(wake.reason).toContain("自动重开失败");
    expect(controller.isOverdue(5000 + CAMERA_RECOVERY_DEADLINE_MS + 1)).toBe(true);
    expect(controller.tick(5000 + CAMERA_RECOVERY_DEADLINE_MS + 1)).toMatchObject({ action: "wait_user" });
    setOpenResult(true);
    const retry = controller.userRetry(12000);
    expect(retry.phase).toBe("recovered");
    expect(retry.action).toBe("none");
    expect(stats().opens).toBe(2);
  });

  it("权限被撤销 → waiting_permission，授权后自动重开恢复", () => {
    const { controller } = makeController();
    const revoked = controller.handle({ type: "permission_revoked", at: 100 });
    expect(revoked).toMatchObject({ phase: "waiting_permission", action: "request_permission" });
    const granted = controller.handle({ type: "permission_granted", at: 1200 });
    expect(granted.phase).toBe("recovered");
    expect(granted.withinWindow).toBe(true);
  });

  it("open 抛异常被兜底：0 崩溃并回退到等待用户重试", () => {
    const { controller } = makeController({ throwOnOpen: true });
    const result = controller.handle({ type: "usb_replug", at: 300 });
    expect(result).toMatchObject({ phase: "faulted", action: "wait_user", crashed: false });
  });

  it("故障注入表事件全覆盖：取流异常/打开失败/未知事件均安全返回", () => {
    const events: CameraFaultEvent[] = [
      { type: "stream_error", at: 10, reason: "帧超时" },
      { type: "open_error", at: 20, reason: "设备忙" },
      { type: "usb_unplug", at: 30 },
      { type: "usb_replug", at: 40 },
      { type: "sleep_wake", at: 50 },
      { type: "permission_revoked", at: 60 },
      { type: "permission_granted", at: 70 },
      { type: "unknown" as unknown as CameraFaultEvent["type"], at: 80 } as CameraFaultEvent,
    ];
    for (const event of events) {
      const { controller } = makeController();
      const decision = controller.handle(event);
      expect(decision.crashed).toBe(false);
      expect(typeof decision.phase).toBe("string");
    }
    const failedStream = makeController();
    expect(failedStream.controller.handle({ type: "stream_error", at: 10, reason: "帧超时" })).toMatchObject({ phase: "faulted", action: "close" });
    expect(failedStream.controller.handle({ type: "open_error", at: 20 }).reason).toContain("打开摄像头失败");
  });
});
