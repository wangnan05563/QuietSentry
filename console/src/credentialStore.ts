import { invoke } from "@tauri-apps/api/core";

export interface CredentialRecord {
  deviceId: string;
  targetName: string;
  backend: string;
  tokenLength: number;
}

export interface CredentialStatus {
  deviceId: string;
  present: boolean;
  backend: string;
}

export async function provisionDeviceCredential(deviceId: string): Promise<CredentialRecord> {
  return invoke<CredentialRecord>("credential_provision", { deviceId });
}

export async function readDeviceCredentialStatus(deviceId: string): Promise<CredentialStatus> {
  return invoke<CredentialStatus>("credential_status", { deviceId });
}

export async function removeDeviceCredential(deviceId: string): Promise<boolean> {
  return invoke<boolean>("credential_remove", { deviceId });
}
