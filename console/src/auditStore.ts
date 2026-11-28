import { invoke } from "@tauri-apps/api/core";
import type { AuditEntry } from "./types";

export interface BackendAuditRecord {
  id: number;
  occurredAt: string;
  actor: string;
  action: string;
  result: string;
  detail: string | null;
  redacted: boolean;
}

export interface AuditStoreInfo {
  path: string;
  schemaVersion: number;
  recordCount: number;
}

export function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function toEntry(record: BackendAuditRecord): AuditEntry {
  const parsed = new Date(record.occurredAt);
  const at = Number.isNaN(parsed.getTime())
    ? record.occurredAt
    : parsed.toLocaleTimeString("zh-CN", { hour12: false });
  return { id: record.id, at, action: record.action, result: record.result };
}

export async function loadAuditLog(limit = 100): Promise<AuditEntry[]> {
  if (!hasTauriRuntime()) return [];
  const records = await invoke<BackendAuditRecord[]>("audit_list", { limit });
  return records.map(toEntry);
}

export async function appendAuditLog(
  action: string,
  result: string,
  detail?: string,
): Promise<AuditEntry | null> {
  if (!hasTauriRuntime()) return null;
  const record = await invoke<BackendAuditRecord>("audit_append", {
    action,
    result,
    detail: detail ?? null,
  });
  return toEntry(record);
}

export async function exportAuditLog(): Promise<string | null> {
  if (!hasTauriRuntime()) return null;
  return invoke<string>("audit_export");
}

export async function readAuditStoreInfo(): Promise<AuditStoreInfo | null> {
  if (!hasTauriRuntime()) return null;
  return invoke<AuditStoreInfo>("audit_store_info");
}
