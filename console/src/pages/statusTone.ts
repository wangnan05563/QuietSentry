import type { DeviceState } from "../types";

/** 设备状态对应的徽标色调，监控卡与设备页共用。 */
export const deviceStateTone: Record<DeviceState, string> = {
  online: "ok",
  offline: "off",
  paused: "warn",
  masked: "warn",
  auth_expired: "danger",
  insecure: "danger",
  error: "danger",
};
