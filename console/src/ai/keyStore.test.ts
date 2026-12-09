import { describe, expect, it } from "vitest";
import {
  MemoryVault,
  TauriVault,
  UnavailableVault,
  credentialTarget,
  hasModelKey,
  maskKey,
  readModelKey,
  removeModelKey,
  storeModelKey,
  validateAiKey,
} from "./keyStore";

describe("AI 密钥校验与脱敏", () => {
  it("拒绝过短、含空白与占位密钥", () => {
    expect(validateAiKey("short").ok).toBe(false);
    expect(validateAiKey("has space in key 123456").ok).toBe(false);
    expect(validateAiKey("your-api-key").ok).toBe(false);
    expect(validateAiKey("sk-xxxxxxxxxxxx").ok).toBe(false);
    expect(validateAiKey("sk-live-1234567890abcdef").ok).toBe(true);
  });

  it("掩码只暴露前后少量字符", () => {
    expect(maskKey("sk-live-1234567890abcdef")).toBe("sk-****cdef");
    expect(maskKey("short")).toBe("****");
  });

  it("凭据 target 拒绝非法模型标识", () => {
    expect(credentialTarget("qwen-local")).toBe("QuietSentry/ai/qwen-local");
    expect(() => credentialTarget("../escape")).toThrow();
    expect(() => credentialTarget("has space")).toThrow();
  });
});

describe("密钥存储契约", () => {
  it("合法密钥可写入、查询、删除，且不在 target 中暴露密钥", async () => {
    const vault = new MemoryVault();
    await storeModelKey(vault, "cloud-a", "sk-live-abcdef1234567890");
    expect(await hasModelKey(vault, "cloud-a")).toBe(true);
    expect(await readModelKey(vault, "cloud-a")).toBe("sk-live-abcdef1234567890");
    expect(await removeModelKey(vault, "cloud-a")).toBe(true);
    expect(await hasModelKey(vault, "cloud-a")).toBe(false);
  });

  it("非法密钥不写入", async () => {
    const vault = new MemoryVault();
    await expect(storeModelKey(vault, "cloud-a", "short")).rejects.toThrow();
    expect(await hasModelKey(vault, "cloud-a")).toBe(false);
  });

  it("后端不可用时显式失败，不静默明文存储", async () => {
    const vault = new UnavailableVault();
    await expect(storeModelKey(vault, "cloud-a", "sk-live-abcdef1234567890")).rejects.toThrow(/DPAPI/);
    expect(await vault.has("anything")).toBe(false);
  });
});

describe("Tauri Credential Manager 适配", () => {
  it("把模型标识与密钥交给 Rust，并按模型标识回读", async () => {
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const vault = new TauriVault(async (command, args = {}) => {
      calls.push({ command, args });
      if (command === "ai_key_status") return { present: true, backend: "windows-credential-manager" };
      if (command === "ai_key_store") return { present: true, backend: "windows-credential-manager" };
      if (command === "ai_key_read") return "sk-live-abcdef1234567890";
      return true;
    });

    await storeModelKey(vault, "cloud-a", "sk-live-abcdef1234567890");
    expect(calls[0]).toEqual({
      command: "ai_key_store",
      args: { modelId: "cloud-a", key: "sk-live-abcdef1234567890" },
    });
    expect(await hasModelKey(vault, "cloud-a")).toBe(true);
    expect(calls[1]).toEqual({ command: "ai_key_status", args: { modelId: "cloud-a" } });
    expect(await readModelKey(vault, "cloud-a")).toBe("sk-live-abcdef1234567890");
    expect(calls[2]).toEqual({ command: "ai_key_read", args: { modelId: "cloud-a" } });
    expect(await removeModelKey(vault, "cloud-a")).toBe(true);
    expect(calls[3]).toEqual({ command: "ai_key_remove", args: { modelId: "cloud-a" } });
  });

  it("拒绝绕过 credentialTarget 的任意 target", async () => {
    let invoked = false;
    const vault = new TauriVault(async () => {
      invoked = true;
      return true;
    });
    await expect(vault.set("Other/ai/key", "sk-live-abcdef1234567890")).rejects.toThrow(/QuietSentry\/ai/);
    expect(invoked).toBe(false);
  });

  it("Rust 未确认写入时显式失败", async () => {
    const vault = new TauriVault(async () => ({ present: false }));
    await expect(storeModelKey(vault, "cloud-a", "sk-live-abcdef1234567890")).rejects.toThrow(/未确认/);
  });
});
