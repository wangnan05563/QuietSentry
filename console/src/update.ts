export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  signature?: string;
}

export interface UpdateCheck {
  state: "up_to_date" | "available" | "rejected" | "requires_restart";
  version: string;
  action: string;
  reason: string;
  requiresUserConfirm: boolean;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

export function compareVersions(left: string, right: string): number | null {
  const a = SEMVER.exec(left.trim());
  const b = SEMVER.exec(right.trim());
  if (!a || !b) return null;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value.trim());
}

export function checkUpdate(currentVersion: string, manifest: UpdateManifest): UpdateCheck {
  if (!isHttpsUrl(manifest.url)) {
    return {
      state: "rejected",
      version: currentVersion,
      action: "停止更新",
      reason: "更新包必须通过 HTTPS 分发；已拒绝明文地址。",
      requiresUserConfirm: false,
    };
  }
  if (!isSha256(manifest.sha256)) {
    return {
      state: "rejected",
      version: currentVersion,
      action: "核对发布摘要",
      reason: "更新包缺少合法 SHA-256 摘要；已拒绝安装。",
      requiresUserConfirm: false,
    };
  }
  if (!manifest.signature?.trim()) {
    return {
      state: "rejected",
      version: currentVersion,
      action: "联系发布者",
      reason: "Tauri Updater 签名不可关闭；当前清单没有签名，已拒绝。",
      requiresUserConfirm: false,
    };
  }
  const comparison = compareVersions(manifest.version, currentVersion);
  if (comparison === null) {
    return {
      state: "rejected",
      version: currentVersion,
      action: "核对版本号",
      reason: "清单版本号不是合法 semver，无法判断升级/降级。",
      requiresUserConfirm: false,
    };
  }
  if (comparison < 0) {
    return {
      state: "rejected",
      version: currentVersion,
      action: "拒绝降级",
      reason: "更新版本低于当前版本；已拒绝降级以保护数据库。",
      requiresUserConfirm: false,
    };
  }
  if (comparison === 0) {
    return {
      state: "up_to_date",
      version: currentVersion,
      action: "无需处理",
      reason: "当前已是最新版本。",
      requiresUserConfirm: false,
    };
  }
  return {
    state: "available",
    version: manifest.version,
    action: "确认后重启安装",
    reason: "HTTPS、摘要与签名齐备，版本更高；安装前保存状态并提示应用将退出。",
    requiresUserConfirm: true,
  };
}
