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

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const BUILD_SUFFIX = /^\d{8}\.\d+$/;

/**
 * Console 的发版标签是 `0.1.0-YYYYMMDD.N`，其中 prerelease 段是构建序号，
 * 不是 semver 意义上的预发布版本。只比较前三段会把每个补丁版都判成与
 * `0.1.0` 相同；按标准 semver 又会把补丁版判成更低。这里把 `YYYYMMDD.N`
 * 当作构建号：带构建号的版本高于裸 `0.1.0`；其他 prerelease 仍按 semver。
 */
export function compareVersions(left: string, right: string): number | null {
  const a = SEMVER.exec(left.trim());
  const b = SEMVER.exec(right.trim());
  if (!a || !b) return null;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const leftPre = a[4];
  const rightPre = b[4];
  if (leftPre === undefined && rightPre === undefined) return 0;
  if (leftPre === undefined) {
    // 裸 0.1.0 低于带构建号的 0.1.0-YYYYMMDD.N；但高于普通 prerelease。
    return rightPre && BUILD_SUFFIX.test(rightPre) ? -1 : 1;
  }
  if (rightPre === undefined) {
    return BUILD_SUFFIX.test(leftPre) ? 1 : -1;
  }
  const leftParts = leftPre.split(".");
  const rightParts = rightPre.split(".");
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null) {
      return leftNumber > rightNumber ? 1 : -1;
    }
    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;
    return leftPart > rightPart ? 1 : -1;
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
