import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface ManualTarget {
  host: string;
  port: number;
  origin: string;
  httpOnly: boolean;
}

export interface ManualProbe {
  target: ManualTarget;
  reachable: boolean;
  resolvedAddress: string | null;
  latencyMs: number;
  classification: string;
  message: string;
}

export function demoManualProbe(host: string, port: number): ManualProbe {
  const normalizedHost = host.trim().replace(/^\[|\]$/g, "");
  const httpOnly = port === 80 || port === 8080;
  return {
    target: {
      host: normalizedHost,
      port,
      origin: `https://${normalizedHost}:${port}`,
      httpOnly,
    },
    reachable: !httpOnly,
    resolvedAddress: httpOnly ? null : `${normalizedHost}:${port}`,
    latencyMs: 12,
    classification: httpOnly ? "insecure_http_only" : "reachable",
    message: httpOnly ? "该端口是 HTTP-only，P0 不允许配对或发送令牌。" : "浏览器预览：地址格式通过，未发起真实 TCP 探测。",
  };
}

export async function probeManualTarget(host: string, port: number, timeoutMs = 1500): Promise<ManualProbe> {
  if (!hasTauriRuntime()) return demoManualProbe(host, port);
  return invoke<ManualProbe>("probe_manual_target", { host, port, timeoutMs });
}
