import { describe, expect, it } from "vitest";
import {
  AI_ONBOARDING_STORAGE_KEY,
  describePrivacyMode,
  hasCompletedAiOnboarding,
  markAiOnboardingDone,
  onboardingCopy,
} from "./privacyStatus";
import { MemoryKeyValueStorage } from "./persistence";

describe("T09069 隐私状态动态文案与首次开启引导", () => {
  it("按模型策略推导 本地/云端/混合/未配置", () => {
    expect(describePrivacyMode([{ privacy: "local", enabled: true, kind: "vlm" }]).label).toContain("本地");
    expect(describePrivacyMode([{ privacy: "cloud", enabled: true, kind: "vlm" }]).label).toContain("云端");
    const mixed = describePrivacyMode([
      { privacy: "local", enabled: true, kind: "vlm" },
      { privacy: "cloud", enabled: true, kind: "vlm" },
    ]);
    expect(mixed.key).toBe("mixed");
    expect(mixed.label).toContain("混合");
    expect(describePrivacyMode([{ privacy: "local", enabled: false }]).key).toBe("none");
    // 禁用云端后只剩本地，不会误报云端/混合
    expect(
      describePrivacyMode([
        { privacy: "local", enabled: true, kind: "vlm" },
        { privacy: "cloud", enabled: false, kind: "vlm" },
      ]).key,
    ).toBe("local");
  });

  it("首次开启引导标记只写一次且可读取", () => {
    const storage = new MemoryKeyValueStorage();
    expect(hasCompletedAiOnboarding(storage)).toBe(false);
    markAiOnboardingDone(storage);
    expect(hasCompletedAiOnboarding(storage)).toBe(true);
    expect(storage.getItem(AI_ONBOARDING_STORAGE_KEY)).toBe("1");
    // 存储不可用时仍返回 false，不抛异常
    expect(hasCompletedAiOnboarding({ getItem: () => { throw new Error("x"); }, setItem: () => undefined })).toBe(false);
  });

  it("引导文案包含读取内容、隐私与关闭影响", () => {
    const copy = onboardingCopy(describePrivacyMode([{ privacy: "cloud", enabled: true, kind: "vlm" }]));
    expect(copy.readScope).toContain("不读取音频");
    expect(copy.privacy).toContain("云端");
    expect(copy.closeImpact).toContain("只读");
    expect(copy.closeImpact).toContain("监控与录像不受影响");
  });
});