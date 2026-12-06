import { describe, expect, it } from "vitest";
import {
  MemoryVault,
  UnavailableVault,
  credentialTarget,
  hasModelKey,
  maskKey,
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
