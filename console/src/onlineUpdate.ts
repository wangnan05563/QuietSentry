import { invoke } from "@tauri-apps/api/core";
import { hasTauriRuntime } from "./auditStore";
import { compareVersions, isHttpsUrl, isSha256 } from "./update";

/** T06952：Console 的在线更新只认项目内置仓库，地址不开放手输 */
export const CONSOLE_REPO = "wangnan05563/QuietSentry";

export interface GitHubAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  digest?: string | null;
}

export interface GitHubRelease {
  tag_name: string;
  html_url: string;
  body?: string;
  published_at?: string;
  assets?: GitHubAsset[];
}

export interface ConsoleInstaller {
  name: string;
  url: string;
  sha256: string;
  size: number;
}

export interface OnlineUpdateState {
  state: "up_to_date" | "available" | "rejected" | "no_asset";
  currentVersion: string;
  latestVersion: string;
  publishedAt: string;
  notes: string;
  pageUrl: string;
  installer: ConsoleInstaller | null;
  reason: string;
}

export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^v/i, "");
}

/** GitHub 资产 digest 形如 sha256:<64 hex>；没有摘要的安装包不允许自动下载 */
export function parseDigest(digest?: string | null): string {
  const match = /^sha256:([a-f0-9]{64})$/i.exec((digest ?? "").trim());
  return match ? match[1].toLowerCase() : "";
}

/** 优先 x64 setup.exe，其次任意 .exe，最后 .msi；名字只用于展示与落盘，不参与命令拼接 */
export function selectInstaller(assets: GitHubAsset[] = []): GitHubAsset | null {
  const candidates = assets.filter(
    (asset) =>
      isHttpsUrl(asset.browser_download_url) &&
      /\.(exe|msi)$/i.test(asset.name) &&
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(asset.browser_download_url),
  );
  const score = (asset: GitHubAsset) => {
    let value = 0;
    if (/\.exe$/i.test(asset.name)) value += 4;
    if (/setup/i.test(asset.name)) value += 3;
    if (/x64|x86_64|amd64/i.test(asset.name)) value += 2;
    if (/\.msi$/i.test(asset.name)) value += 1;
    return value;
  };
  return candidates.sort((left, right) => score(right) - score(left))[0] ?? null;
}

export function evaluateRelease(
  currentVersion: string,
  release: GitHubRelease,
): OnlineUpdateState {
  const latestVersion = normalizeTag(release.tag_name ?? "");
  const base = {
    currentVersion,
    latestVersion,
    publishedAt: release.published_at ?? "",
    notes: (release.body ?? "").trim(),
    pageUrl: isHttpsUrl(release.html_url) ? release.html_url : "",
  };
  if (compareVersions(latestVersion, currentVersion) === null) {
    return { ...base, state: "rejected", installer: null, reason: "发布标签不是合法的三段版本号。" };
  }
  const comparison = compareVersions(latestVersion, currentVersion);
  if (comparison === 0) {
    return { ...base, state: "up_to_date", installer: null, reason: "当前已是最新版本。" };
  }
  if (comparison !== null && comparison < 0) {
    return { ...base, state: "rejected", installer: null, reason: "远端版本低于当前版本，已拒绝降级。" };
  }
  const asset = selectInstaller(release.assets);
  if (!asset) {
    return { ...base, state: "no_asset", installer: null, reason: "最新发布没有 Windows 安装包，请前往发布页查看。" };
  }
  const sha256 = parseDigest(asset.digest);
  if (!sha256 || !isSha256(sha256)) {
    return {
      ...base,
      state: "rejected",
      installer: null,
      reason: "安装包缺少 GitHub 提供的 SHA-256 摘要，已拒绝自动下载。",
    };
  }
  return {
    ...base,
    state: "available",
    installer: {
      name: asset.name,
      url: asset.browser_download_url,
      sha256,
      size: asset.size ?? 0,
    },
    reason: "HTTPS、内置仓库与 SHA-256 摘要齐备；下载后校验摘要再启动安装器。",
  };
}

export async function fetchLatestConsoleRelease(
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubRelease> {
  const response = await fetchImpl(`https://api.github.com/repos/${CONSOLE_REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
  return (await response.json()) as GitHubRelease;
}

/** 下载、校验 SHA-256、启动安装器都由 Rust 侧完成；浏览器预览只打开下载页 */
export async function installConsoleUpdate(installer: ConsoleInstaller): Promise<string> {
  if (!hasTauriRuntime()) {
    window.open(installer.url, "_blank", "noopener,noreferrer");
    return "浏览器预览环境：已打开安装包下载地址，请在打包后的应用内执行一键安装。";
  }
  return invoke<string>("online_update_install", {
    url: installer.url,
    sha256: installer.sha256,
    fileName: installer.name,
  });
}
