import type { Role } from "./types";

export interface DeviceAuthorization {
  id: string;
  role: Role;
  label: string;
  current: boolean;
  expiresAt?: string;
}

export interface RevokeResult {
  removed: DeviceAuthorization;
  remaining: DeviceAuthorization[];
  disconnect: boolean;
  code: string;
  message: string;
}

const MAX_AUTHORIZATIONS = 5;

export function seedAuthorizations(deviceId: number, count: number): DeviceAuthorization[] {
  const safeCount = Math.max(1, Math.min(MAX_AUTHORIZATIONS, Math.round(count)));
  const records: DeviceAuthorization[] = [
    { id: `${deviceId}-owner`, role: "Owner", label: "本机 Owner", current: true },
  ];
  for (let index = 1; index < safeCount; index += 1) {
    records.push({
      id: `${deviceId}-member-${index}`,
      role: index === safeCount - 1 && safeCount >= 4 ? "Guest" : "Member",
      label: index === safeCount - 1 && safeCount >= 4 ? `访客 ${index}` : `家庭成员 ${index}`,
      current: false,
      expiresAt: index === safeCount - 1 && safeCount >= 4 ? "今天 22:00（限时）" : undefined,
    });
  }
  return records;
}

export function authorizationSummary(records: DeviceAuthorization[]): string {
  const roles = records.reduce<Record<string, number>>((accumulator, record) => {
    accumulator[record.role] = (accumulator[record.role] ?? 0) + 1;
    return accumulator;
  }, {});
  return `Owner ${roles.Owner ?? 0} · Member ${roles.Member ?? 0} · Guest ${roles.Guest ?? 0}`;
}

/** T06727：撤销当前身份或最后一个 Owner 时必须断开本机连接。 */
export function revokeAuthorization(records: DeviceAuthorization[], id: string): RevokeResult {
  const target = records.find((record) => record.id === id);
  if (!target) throw new Error("authorization_not_found");
  const remaining = records.filter((record) => record.id !== id);
  const hasOwner = remaining.some((record) => record.role === "Owner");
  const disconnect = target.current || (target.role === "Owner" && !hasOwner);
  return {
    removed: target,
    remaining,
    disconnect,
    code: disconnect ? "revoked_disconnected" : "revoked",
    message: disconnect
      ? `已撤销 ${target.label} 的授权；本机连接已断开，需重新配对。`
      : `已撤销 ${target.label} 的授权；其他身份不受影响。`,
  };
}
