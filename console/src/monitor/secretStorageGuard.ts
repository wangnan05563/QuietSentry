/**
 * 令牌安全存储边界（PRD NFR-PCM-S3）：
 * 令牌/配对码只能进入 Windows Credential Manager（DPAPI 保护）；SQLite、localStorage、
 * 日志、诊断包、崩溃转储必须 0 明文。本模块提供持久化白名单与泄露扫描，供落盘前自检。
 */
export interface PersistedDeviceLike {
  id: number;
  name: string;
  host: string;
  port: number;
  role: string;
  stream: string;
  authorizedCount?: number;
  fingerprint?: string;
  thermal?: unknown;
  battery?: unknown;
  real?: boolean;
}

const FORBIDDEN_KEY = /^(token|accessToken|deviceToken|authToken|bearer|authorization|pairCode|pairingCode|pairing_code|pair_code|pin|devicePin)$/i;
const SECRET_VALUE_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "bearer-header", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i },
  { name: "token-assignment", pattern: /\b(access_token|device_token|token|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/i },
  { name: "pairing-code", pattern: /\b(pairCode|pairingCode|pairing_code|pair_code)["']?\s*[:=]\s*["']?\d{4,8}\b/i },
];

export function toPersistedDeviceRecord(device: PersistedDeviceLike): Record<string, unknown> {
  const record: Record<string, unknown> = {
    id: device.id,
    name: device.name,
    host: device.host,
    port: device.port,
    role: device.role,
    stream: device.stream,
    authorizedCount: device.authorizedCount,
    fingerprint: device.fingerprint,
    thermal: device.thermal,
    battery: device.battery,
    real: true,
  };
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEY.test(key)) delete record[key];
    if (record[key] === undefined) delete record[key];
  }
  return record;
}

/** 递归扫描对象中的敏感键名，返回违规路径（不含敏感值本身）。 */
export function findForbiddenSecretKeys(value: unknown, path = "$"): string[] {
  const violations: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => violations.push(...findForbiddenSecretKeys(item, `${path}[${index}]`)));
    return violations;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) violations.push(`${path}.${key}`);
      else violations.push(...findForbiddenSecretKeys(child, `${path}.${key}`));
    }
  }
  return violations;
}

export function scanPlaintextSecrets(source: string, text: string): string[] {
  const hits: string[] = [];
  for (const rule of SECRET_VALUE_PATTERNS) {
    if (rule.pattern.test(text)) hits.push(`${source}:${rule.name}`);
  }
  return hits;
}

/** 落盘前二次校验：命中任一规则抛出异常，阻断写入。 */
export function assertNoPlaintextSecrets(source: string, payload: unknown): void {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  const violations = [...scanPlaintextSecrets(source, serialized), ...findForbiddenSecretKeys(payload).map((path) => `${source}:key:${path}`)];
  if (violations.length > 0) {
    throw new Error(`检测到敏感信息禁止落盘（${source}）：${violations.join(", ")}`);
  }
}
