import { describe, expect, it } from "vitest";
import { DEFAULT_AI_MODELS, loadModels, parseModels, persistModels, upsertModel } from "./modelConfig";
import type { AiModel } from "./types";

const STORAGE_KEY = "quietsentry.ai.models.v1";

class MemoryStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

const custom: AiModel = {
  id: "local-vlm-2",
  kind: "vlm",
  baseUrl: "http://192.168.1.20:11434/v1",
  model: "qwen2.5vl:7b",
  privacy: "local",
  capabilities: { vision: true, tools: false, jsonMode: true, maxImages: 4, contextTokens: 8192 },
  enabled: true,
};

describe("AI 模型配置", () => {
  it("未配置时回退默认本地端点", () => {
    const storage = new MemoryStorage();
    const models = loadModels(storage);
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe("local-vlm");
    expect(models[0].baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(models[0].privacy).toBe("local");
  });

  it("坏数据与空列表可区分：坏 JSON 回退默认，显式空列表表示未配置模型", () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEY, "{not json");
    expect(loadModels(storage)[0].id).toBe(DEFAULT_AI_MODELS[0].id);
    storage.setItem(STORAGE_KEY, "[]");
    expect(loadModels(storage)).toEqual([]);
  });

  it("自由解析只接受结构完整的模型", () => {
    const raw = JSON.stringify([custom, { id: "bad" }, { ...custom, privacy: "weird" }]);
    const models = parseModels(raw);
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe("local-vlm-2");
  });

  it("持久化后可原样读回，并按 id 覆盖", () => {
    const storage = new MemoryStorage();
    persistModels([custom], storage);
    expect(loadModels(storage)[0].model).toBe("qwen2.5vl:7b");
    const replaced = upsertModel([custom], { ...custom, model: "qwen3-vl:4b" });
    expect(replaced).toHaveLength(1);
    expect(replaced[0].model).toBe("qwen3-vl:4b");
  });
});
