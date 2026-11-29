import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";
import { roleCan } from "./domain";
import type { Role } from "./types";

export interface PauseAuthorization {
  allowed: boolean;
  code: string;
  message: string;
}

export async function precheckPause(role: Role, deviceState: string): Promise<PauseAuthorization> {
  if (hasTauriRuntime()) {
    return invoke<PauseAuthorization>("pause_precheck", { role, deviceState });
  }
  if (!roleCan(role, "pause_capture")) {
    return { allowed: false, code: "owner_required", message: "只有 Owner 可以暂停采集。" };
  }
  if (deviceState !== "online") {
    return { allowed: false, code: "device_not_online", message: `设备状态为 ${deviceState}，不能暂停。` };
  }
  return { allowed: true, code: "ok", message: "允许发起暂停。" };
}

export async function requestPause(host: string, port: number): Promise<void> {
  if (!host.trim()) throw new Error("host_required");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port_invalid");
  if (port === 80 || port === 8080) throw new Error("http_only");
  throw new Error("no_transport: 当前未接入设备暂停 HTTP 通道；不会伪造成功");
}
