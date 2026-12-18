import { describe, expect, it } from "vitest";
import { OUTPUT_SCHEMA_HINT, OBSERVATION_SCHEMA_VERSION, SYSTEM_PROMPT, buildVerifyRequest } from "./vlmEngine";
import { validateObservation } from "./resultValidator";
import { buildSceneTemplate } from "./sceneTemplates";
import type { EvidenceFrame } from "./types";

const scene = buildSceneTemplate("door", { cameraId: "1", now: 1 });
const frames: EvidenceFrame[] = [{ index: 0, atMs: 0, purpose: "during", hash: "h0" }];

function validate(raw: Record<string, unknown>, sceneOverride = scene) {
  return validateObservation({
    raw,
    eventId: "e1",
    scene: sceneOverride,
    modelId: "agnes-3.0-flash",
    frames,
    latencyMs: 20,
    costCny: 0,
    now: 1000,
  });
}

describe("T09071 统一 VLM 结构化输出 Schema", () => {
  it("提示词与输出示例采用统一 v2 字段并注明兼容映射", () => {
    expect(OBSERVATION_SCHEMA_VERSION).toBe("ai_observation_v2");
    expect(OUTPUT_SCHEMA_HINT).toContain('"subject"');
    expect(OUTPUT_SCHEMA_HINT).toContain('"action"');
    expect(OUTPUT_SCHEMA_HINT).toContain('"risk"');
    expect(OUTPUT_SCHEMA_HINT).toContain('"evidence"');
    expect(OUTPUT_SCHEMA_HINT).toContain('"uncertain_reason"');
    expect(OUTPUT_SCHEMA_HINT).toContain("evidence_indices");
    expect(SYSTEM_PROMPT).toContain("uncertain_reason");
    const request = buildVerifyRequest(scene, {
      eventId: "e1",
      deviceId: "1",
      type: "human",
      occurredAt: 1,
      confidence: 0.8,
    }, frames);
    expect(request.user).toContain("ai_observation_v2");
    expect(request.user).toContain('"subject"');
  });

  it("接受统一 v2 输出并保留 subject/action/risk/uncertain_reason 与 schemaVersion", () => {
    const result = validate({
      subject: "person",
      action: "在门口徘徊",
      risk: "watch",
      summary: "门口有人在徘徊",
      labels: ["stranger"],
      confidence: 0.9,
      evidence: [0],
      uncertain_reason: "",
    });
    expect(result.ok).toBe(true);
    const obs = result.observation!;
    expect(obs.schemaVersion).toBe("ai_observation_v2");
    expect(obs.subject).toBe("person");
    expect(obs.action).toBe("在门口徘徊");
    expect(obs.risk).toBe("watch");
    expect(obs.uncertainReason).toBeUndefined();
    expect(obs.severity).toBe("urgent");
  });

  it("兼容旧 v1 响应（evidence_indices，无新字段），保持原行为", () => {
    const result = validate({
      summary: "门口有人",
      labels: ["person"],
      confidence: 0.9,
      evidence_indices: [0],
    });
    expect(result.ok).toBe(true);
    expect(result.observation?.schemaVersion).toBe("ai_observation_v1");
  });

  it("保留 schema/边界/枚举/证据帧/安全校验与低置信度 uncertain", () => {
    const base = {
      subject: "person",
      action: "门口徘徊",
      risk: "watch",
      summary: "门口有人徘徊",
      labels: ["person"],
      confidence: 0.9,
      evidence: [0],
      uncertain_reason: "",
    };
    expect(validate({ ...base, evidence: undefined }).reason).toContain("缺少证据帧");
    expect(validate({ ...base, evidence: [] }).reason).toContain("缺少证据帧");
    expect(validate({ ...base, evidence: [5] }).reason).toContain("证据帧序号越界");
    expect(validate({ ...base, risk: "critical" }).reason).toContain("risk");
    expect(validate({ ...base, subject: "人".repeat(41) }).reason).toContain("subject");
    expect(validate({ ...base, action: "动".repeat(81) }).reason).toContain("action");
    expect(validate({ ...base, uncertain_reason: "因".repeat(121) }).reason).toContain("uncertain_reason");
    expect(validate({ ...base, action: "这个人名叫张三" }).reason).toContain("身份");
    expect(validate({ ...base, subject: "发烧生病" }).reason).toContain("医疗");

    // 显式不确定原因：即使置信度高也落为 uncertain 且不告警
    const explicit = validate({ ...base, uncertain_reason: "画面被遮挡" });
    expect(explicit.ok).toBe(true);
    expect(explicit.observation?.uncertain).toBe(true);
    expect(explicit.observation?.severity).toBe("info");
    expect(explicit.observation?.uncertainReason).toBe("画面被遮挡");

    // 低置信度：自动 uncertain 并补默认原因
    const low = validate({ ...base, confidence: 0.3 });
    expect(low.ok).toBe(true);
    expect(low.observation?.uncertain).toBe(true);
    expect(low.observation?.severity).toBe("info");
    expect(low.observation?.uncertainReason).toBeTruthy();
  });

  it("模型 risk 不越权升级场景严重级别", () => {
    const downgraded = {
      ...scene,
      decision: { ...scene.decision, severityMap: { stranger: "watch" as const } },
    };
    const result = validate(
      {
        subject: "person",
        action: "短暂经过",
        risk: "urgent",
        summary: "门口有人经过",
        labels: ["stranger"],
        confidence: 0.9,
        evidence: [0],
        uncertain_reason: "",
      },
      downgraded,
    );
    expect(result.ok).toBe(true);
    expect(result.observation?.risk).toBe("urgent");
    expect(result.observation?.severity).toBe("watch");
  });
});