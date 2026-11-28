import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface PairingClaim {
  method: "code" | "invite";
  target: { host: string; port: number; origin: string; httpOnly: boolean };
  fingerprint: string;
  secretLength: number;
  secretMask: string;
  oneTime: boolean;
}

export async function validatePairingClaim(
  secret: string,
  host: string,
  port: number,
  fingerprint: string,
): Promise<PairingClaim> {
  if (hasTauriRuntime()) {
    return invoke<PairingClaim>("validate_pairing_claim", { secret, host, port, fingerprint });
  }
  const raw = secret.trim();
  if (raw.startsWith("quietsentry://")) {
    throw new Error("浏览器预览不支持解析配对链接；请直接粘贴邀请令牌。");
  }
  if (!/^\d{6}$/.test(raw) && !/^[A-Za-z0-9_-]{16,64}$/.test(raw)) {
    throw new Error("请输入 6 位配对码或一次性邀请令牌。");
  }
  if (!fingerprint.trim()) throw new Error("配对前必须核对设备指纹。");
  return {
    method: /^\d{6}$/.test(raw) ? "code" : "invite",
    target: { host, port, origin: `https://${host}:${port}`, httpOnly: port === 80 || port === 8080 },
    fingerprint,
    secretLength: raw.length,
    secretMask: /^\d{6}$/.test(raw) ? "••••••" : `${raw.slice(0, 4)}…${raw.slice(-4)}`,
    oneTime: !/^\d{6}$/.test(raw),
  };
}
