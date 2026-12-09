/**
 * AI 密钥存储契约（PRD §10.6：DPAPI 存储、日志脱敏、不写 SQLite 明文）。
 *
 * 说明：真实的 Windows Credential Manager / DPAPI 适配由 Rust core 提供；
 * 本模块定义接口、校验与脱敏策略，测试使用内存实现，禁止把密钥落到 localStorage。
 */

export interface SecretVault {
  set(name: string, value: string): Promise<void>;
  has(name: string): Promise<boolean>;
  /** 云模型调用前回读；仅限已存密钥的模型标识，错误信息不得包含密钥。 */
  get(name: string): Promise<string | null>;
  remove(name: string): Promise<boolean>;
}

export const AI_KEY_PREFIX = "QuietSentry/ai/";

/** 模型标识白名单：用于拼接凭据 target，防止路径/注入。 */
export function credentialTarget(modelId: string): string {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(modelId)) {
    throw new Error("模型标识只能包含字母、数字、点、下划线或连字符（1–64）");
  }
  return `${AI_KEY_PREFIX}${modelId}`;
}

export function validateAiKey(key: string): { ok: boolean; reason?: string } {
  if (key.length < 16) return { ok: false, reason: "密钥长度不足 16 位" };
  if (key.length > 512) return { ok: false, reason: "密钥超过 512 字节" };
  if (/\s/.test(key)) return { ok: false, reason: "密钥不能包含空白字符" };
  if (/^(changeme|your[-_ ]?key|sk-xxx+)$/i.test(key)) return { ok: false, reason: "不能使用占位密钥" };
  return { ok: true };
}

export function maskKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

export async function storeModelKey(vault: SecretVault, modelId: string, key: string): Promise<void> {
  const check = validateAiKey(key);
  if (!check.ok) throw new Error(check.reason ?? "密钥不合法");
  await vault.set(credentialTarget(modelId), key);
}

export async function hasModelKey(vault: SecretVault, modelId: string): Promise<boolean> {
  return vault.has(credentialTarget(modelId));
}

export async function removeModelKey(vault: SecretVault, modelId: string): Promise<boolean> {
  return vault.remove(credentialTarget(modelId));
}

/** 云模型调用前读取密钥；缺失或后端不可用时返回 null，由调用方降级或提示重新配置。 */
export async function readModelKey(vault: SecretVault, modelId: string): Promise<string | null> {
  return vault.get(credentialTarget(modelId));
}

/** 仅测试/预览用：进程内存储，退出即丢失。 */
export class MemoryVault implements SecretVault {
  private readonly values = new Map<string, string>();

  async set(name: string, value: string): Promise<void> {
    this.values.set(name, value);
  }

  async has(name: string): Promise<boolean> {
    return this.values.has(name);
  }

  async get(name: string): Promise<string | null> {
    return this.values.get(name) ?? null;
  }

  async remove(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
}

/** 生产适配尚未接入 Rust DPAPI 命令时使用：显式失败，不静默降级为明文。 */
export class UnavailableVault implements SecretVault {
  async set(_name: string, _value: string): Promise<void> {
    throw new Error("密钥后端不可用：需要 Rust core 的 DPAPI/Credential Manager 适配");
  }

  async has(_name: string): Promise<boolean> {
    return false;
  }

  async get(_name: string): Promise<string | null> {
    return null;
  }

  async remove(_name: string): Promise<boolean> {
    return false;
  }
}

type InvokeFn = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

function modelIdFromTarget(name: string): string {
  if (!name.startsWith(AI_KEY_PREFIX)) {
    throw new Error("AI 密钥 target 必须以 QuietSentry/ai/ 开头");
  }
  const modelId = name.slice(AI_KEY_PREFIX.length);
  // 复用 credentialTarget 的白名单校验，防止把任意 target 传给 Rust。
  credentialTarget(modelId);
  return modelId;
}

/** Rust core 的 Windows Credential Manager 适配；云调用前经 IPC 按模型标识回读。 */
export class TauriVault implements SecretVault {
  constructor(private readonly invokeImpl?: InvokeFn) {}

  private invoke(command: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.invokeImpl) return this.invokeImpl(command, args);
    return import("@tauri-apps/api/core").then(({ invoke }) => invoke(command, args));
  }

  async set(name: string, value: string): Promise<void> {
    const modelId = modelIdFromTarget(name);
    const result = (await this.invoke("ai_key_store", { modelId, key: value })) as { present?: boolean };
    if (!result?.present) throw new Error("Windows Credential Manager 未确认密钥写入");
  }

  async has(name: string): Promise<boolean> {
    const modelId = modelIdFromTarget(name);
    const result = (await this.invoke("ai_key_status", { modelId })) as { present?: boolean };
    return Boolean(result?.present);
  }

  async get(name: string): Promise<string | null> {
    const modelId = modelIdFromTarget(name);
    const result = await this.invoke("ai_key_read", { modelId });
    return typeof result === "string" && result.length > 0 ? result : null;
  }

  async remove(name: string): Promise<boolean> {
    const modelId = modelIdFromTarget(name);
    return Boolean(await this.invoke("ai_key_remove", { modelId }));
  }
}

/** 仅 Tauri 运行时启用；浏览器预览显式失败，避免把密钥落进 localStorage。 */
export function createDefaultVault(): SecretVault {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) return new TauriVault();
  return new UnavailableVault();
}
