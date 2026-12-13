import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { Icon } from "./icons";
import { IconButton } from "./ui/IconButton";
import {
  CONSOLE_REPO,
  evaluateRelease,
  fetchLatestConsoleRelease,
  installConsoleUpdate,
  type OnlineUpdateState,
} from "./onlineUpdate";

function formatBytes(size: number): string {
  if (!size) return "大小未知";
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * T06952：侧栏「在线更新」入口。
 *
 * 页面一打开就查内置 GitHub 仓库的最新 Release；用户不需要输入地址。
 * “下载并安装”会先把 URL、SHA-256 和文件名交给 Rust 命令，由 Rust 下载、
 * 校验摘要后再启动安装器，前端不会自行执行本地文件。
 */
export function UpdatePage({
  currentVersion,
  onAudit,
  onToast,
}: {
  currentVersion: string;
  onAudit: (action: string, result?: string, detail?: string) => void;
  onToast: (message: string) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<OnlineUpdateState | null>(null);
  const [message, setMessage] = useState("");

  const check = useCallback(async () => {
    setChecking(true);
    setMessage("");
    try {
      const release = await fetchLatestConsoleRelease();
      const next = evaluateRelease(currentVersion, release);
      setResult(next);
      onAudit("在线更新 · 检查", `${next.latestVersion} · ${next.state}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setMessage(`检查失败：${detail}`);
      onAudit("在线更新 · 检查", "失败", detail);
    } finally {
      setChecking(false);
    }
  }, [currentVersion, onAudit]);

  useEffect(() => {
    void check();
  }, [check]);

  const install = async () => {
    if (!result?.installer || installing) return;
    setInstalling(true);
    setMessage("正在下载安装包并校验 SHA-256；校验通过后会启动 Windows 安装器。");
    try {
      const notice = await installConsoleUpdate(result.installer);
      setMessage(notice);
      onToast(notice);
      onAudit("在线更新 · 安装", `${result.latestVersion} · 已启动安装器`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setMessage(`安装未启动：${detail}`);
      onAudit("在线更新 · 安装", "失败", detail);
    } finally {
      setInstalling(false);
    }
  };

  const checkFailed = message.startsWith("检查失败");
  const stateLabel = !result
    ? checkFailed ? "检查失败" : "尚未检查"
    : {
        up_to_date: "已是最新",
        available: "发现新版本",
        rejected: "已拒绝",
        no_asset: "缺少安装包",
      }[result.state];
  const stateTone = result?.state === "available" ? "ok" : result?.state === "rejected" || checkFailed ? "danger" : "warn";

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">内置 GitHub 仓库</span> 无需手输地址
          </div>
          <h1>在线更新</h1>
          <p>打开本页即检查最新发布；安装包必须通过 HTTPS 分发并匹配 GitHub 的 SHA-256 摘要。</p>
        </div>
      </div>
      <div className="settings-grid">
        <section className="panel settings-card update-card" aria-labelledby="updateStatusTitle">
          <h2 id="updateStatusTitle">版本状态</h2>
          <div className="update-version">
            <strong>当前版本 {currentVersion}</strong>
            <span className={`badge ${stateTone}`}>{stateLabel}</span>
          </div>
          <p className="settings-meta">
            仓库：{CONSOLE_REPO} · 仅读取公开 Release，不上传设备信息。
          </p>
          <div className="dialog-actions start">
            <IconButton
              icon={RefreshCw}
              label="重新检查"
              description="重新读取内置 GitHub 仓库的最新 Release"
              busy={checking}
              disabled={installing}
              onClick={() => void check()}
            />
            {result?.state === "available" && result.installer && (
              <IconButton
                icon={Download}
                label="下载并安装"
                description="下载安装包、校验 SHA-256 后启动 Windows 安装器"
                tone="primary"
                busy={installing}
                disabled={checking}
                onClick={() => void install()}
              />
            )}
            {result?.pageUrl && (
              <IconButton
                icon={ExternalLink}
                label="打开发布页"
                description="在浏览器中查看本次发布的说明与资产"
                onClick={() => window.open(result.pageUrl, "_blank", "noopener,noreferrer")}
              />
            )}
          </div>
          {message && <div className="notice" role="status">{message}</div>}
        </section>

        <section className="panel settings-card" aria-labelledby="updateReleaseTitle">
          <h2 id="updateReleaseTitle">最新发布</h2>
          {!result && !checking && <p>尚未取得发布信息。</p>}
          {checking && <p>正在读取内置仓库的 latest Release…</p>}
          {result && (
            <>
              <div className="update-release">
                <strong>{result.latestVersion || "—"}</strong>
                <span>{result.publishedAt ? new Date(result.publishedAt).toLocaleString("zh-CN") : "发布时间未知"}</span>
              </div>
              <p className={`notice ${result.state === "rejected" ? "danger" : result.state === "available" ? "ok" : "warn"}`}>
                {result.reason}
              </p>
              {result.installer && (
                <ul className="update-assets">
                  <li>
                    <Icon name="download" />
                    <span>{result.installer.name}</span>
                    <span className="settings-meta">{formatBytes(result.installer.size)}</span>
                  </li>
                  <li>
                    <Icon name="lock" />
                    <span>SHA-256</span>
                    <code>{result.installer.sha256.slice(0, 16)}…</code>
                  </li>
                </ul>
              )}
              {result.notes && (
                <div className="update-notes">
                  <strong>发布说明</strong>
                  <pre>{result.notes.slice(0, 1200)}</pre>
                </div>
              )}
            </>
          )}
        </section>

        <section className="panel settings-card" aria-labelledby="updateSafetyTitle">
          <h2 id="updateSafetyTitle">更新边界</h2>
          <ul className="security-list">
            {[
              "仓库地址编译在应用内，不开放手动输入",
              "只接受本仓库 Releases 下的 HTTPS 资产",
              "下载后校验 GitHub 提供的 SHA-256 再启动安装器",
              "拒绝降级，避免旧版本改写数据库",
            ].map((text) => (
              <li key={text}>
                <Icon name="check" />
                {text}
              </li>
            ))}
          </ul>
          <div className="notice">Windows 安装器仍会显示 UAC/发布者确认；应用不会静默提权。</div>
        </section>
      </div>
    </>
  );
}
