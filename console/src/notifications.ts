import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface NotificationResult {
  shown: boolean;
  fallback: boolean;
  reason: string;
}

export function decideNotification(enabled: boolean, title: string, body: string): NotificationResult {
  if (!enabled) {
    return { shown: false, fallback: true, reason: "disabled: 用户在设置中关闭了系统通知" };
  }
  if (!title.trim() || !body.trim()) {
    return { shown: false, fallback: true, reason: "notification_empty: 标题或正文为空" };
  }
  return { shown: false, fallback: true, reason: "pending: 等待系统通知结果" };
}

export function notificationMessage(result: NotificationResult): string {
  if (result.shown) return "已发送 Windows 本地通知。";
  if (result.reason.startsWith("disabled")) return "系统通知已关闭；事件仍保留在事件中心。";
  if (result.reason.startsWith("toast_not_available") || result.reason.startsWith("toast_spawn_failed")) {
    return "系统通知不可用；事件已回退到应用内事件中心。";
  }
  return "通知未发送；事件仍保留在应用内。";
}

export async function sendWindowsNotification(
  enabled: boolean,
  title: string,
  body: string,
): Promise<NotificationResult> {
  const decision = decideNotification(enabled, title, body);
  if (!enabled || decision.reason.startsWith("notification_empty")) return decision;
  if (!hasTauriRuntime()) {
    return { shown: false, fallback: true, reason: "browser_preview: 浏览器模式不发送系统通知" };
  }
  return invoke<NotificationResult>("send_windows_notification", { request: { title, body } });
}
