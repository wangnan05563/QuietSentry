import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface AutostartStatus {
  enabled: boolean;
  supported: boolean;
  reason: string;
  command?: string | null;
}

export function autostartMessage(status: AutostartStatus): string {
  if (!status.supported) return "当前环境不支持开机启动注册；仅保存界面开关状态。";
  if (status.enabled) return "已写入当前用户登录启动项，下次登录自动驻留托盘。";
  return "已移除当前用户登录启动项。";
}

export async function readAutostartStatus(): Promise<AutostartStatus> {
  if (!hasTauriRuntime()) {
    return { enabled: false, supported: false, reason: "browser_preview: 浏览器模式不写注册表" };
  }
  return invoke<AutostartStatus>("autostart_status");
}

export async function setAutostart(enabled: boolean): Promise<AutostartStatus> {
  if (!hasTauriRuntime()) {
    return { enabled: false, supported: false, reason: "browser_preview: 浏览器模式不写注册表" };
  }
  return invoke<AutostartStatus>("set_autostart", { enabled });
}
