import { describe, expect, it } from "vitest";
import { evaluateRelease, normalizeTag, parseDigest, selectInstaller, type GitHubRelease } from "./onlineUpdate";

const assets = [
  {
    name: "QuietSentry_0.2.0_x64-setup.exe",
    browser_download_url: "https://github.com/wangnan05563/QuietSentry/releases/download/v0.2.0/QuietSentry_0.2.0_x64-setup.exe",
    size: 13_000_000,
    digest: "sha256:" + "a".repeat(64),
  },
  {
    name: "QuietSentry_0.2.0_x64_en-US.msi",
    browser_download_url: "https://github.com/wangnan05563/QuietSentry/releases/download/v0.2.0/QuietSentry_0.2.0_x64_en-US.msi",
    size: 15_000_000,
    digest: "sha256:" + "b".repeat(64),
  },
];

const release: GitHubRelease = {
  tag_name: "v0.2.0",
  html_url: "https://github.com/wangnan05563/QuietSentry/releases/tag/v0.2.0",
  body: "修复配对发现。",
  published_at: "2026-12-02T00:00:00Z",
  assets,
};

describe("console online update", () => {
  it("优先选择 x64 setup.exe 并解析 GitHub 摘要", () => {
    const selected = selectInstaller(assets);
    expect(selected?.name).toContain("setup.exe");
    expect(parseDigest(selected?.digest)).toBe("a".repeat(64));
    expect(parseDigest("md5:abc")).toBe("");
  });

  it("新版本具备 HTTPS 与摘要时允许安装", () => {
    const state = evaluateRelease("0.1.0", release);
    expect(state.state).toBe("available");
    expect(state.latestVersion).toBe("0.2.0");
    expect(state.installer?.sha256).toBe("a".repeat(64));
  });

  it("同版本、降级与外链资产都不进入安装流程", () => {
    expect(evaluateRelease("0.2.0", release).state).toBe("up_to_date");
    expect(evaluateRelease("0.3.0", release).state).toBe("rejected");
    const external = { ...release, assets: [{ ...assets[0], browser_download_url: "https://evil.example.com/a.exe" }] };
    expect(evaluateRelease("0.1.0", external).state).toBe("no_asset");
    const noDigest = { ...release, assets: [{ ...assets[0], digest: null }] };
    expect(evaluateRelease("0.1.0", noDigest).state).toBe("rejected");
  });

  it("发版补丁号参与版本判断", () => {
    const tagged = { ...release, tag_name: "v0.1.0-20261203.3" };
    expect(evaluateRelease("0.1.0-20261203.2", tagged).state).toBe("available");
    expect(evaluateRelease("0.1.0-20261203.3", tagged).state).toBe("up_to_date");
    expect(evaluateRelease("0.1.0-20261203.4", tagged).state).toBe("rejected");
  });

  it("标签允许 v 前缀，非法标签拒绝", () => {
    expect(normalizeTag("v1.2.3")).toBe("1.2.3");
    expect(evaluateRelease("0.1.0", { ...release, tag_name: "latest" }).state).toBe("rejected");
  });
});
