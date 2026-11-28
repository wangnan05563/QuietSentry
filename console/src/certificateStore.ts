import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";

export interface CertificateVerdict {
  trusted: boolean;
  blockMedia: boolean;
  requiresUserReverification: boolean;
  reason: string;
  expected: string;
  observed: string;
}

function normalize(value: string): string {
  return value.trim().replace(/^SHA256:/i, "").replace(/[^0-9a-f]/gi, "").toUpperCase();
}

export async function verifyCertificatePin(expected: string, observed: string): Promise<CertificateVerdict> {
  if (hasTauriRuntime()) {
    return invoke<CertificateVerdict>("verify_certificate_pin", { expected, observed });
  }
  const trusted = normalize(expected) === normalize(observed) && normalize(expected).length > 0;
  return {
    trusted,
    blockMedia: !trusted,
    requiresUserReverification: !trusted,
    reason: trusted ? "trusted" : expected.trim() ? "certificate_fingerprint_changed" : "unpinned_certificate",
    expected,
    observed,
  };
}
