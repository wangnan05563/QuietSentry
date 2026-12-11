import { useState } from "react";
import { BookOpen, LogOut, ShieldCheck, ShieldX } from "lucide-react";
import { Icon } from "./icons";
import { IconButton } from "./ui/IconButton";
import type { LegalStatus } from "./firstRun";

type FirstRunGateProps = {
  status: LegalStatus;
  onAccept: () => void;
  onDecline: () => void;
  onReopen: () => void;
};

async function exitConsole() {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  } catch {
    window.close();
  }
}

export function FirstRunGate({ status, onAccept, onDecline, onReopen }: FirstRunGateProps) {
  const [confirmed, setConfirmed] = useState(false);

  if (status === "declined") {
    return (
      <div className="first-run" role="dialog" aria-modal="true" aria-labelledby="first-run-declined-title">
        <section className="first-run-card first-run-declined">
          <div className="first-run-badge first-run-badge-blocked">
            <Icon name="lock" />
          </div>
          <p className="first-run-kicker">合法用途未确认</p>
          <h1 id="first-run-declined-title">配对与观看功能已锁定</h1>
          <p className="first-run-lead">
            你尚未确认合法用途，Console 不会发现设备、发起配对或显示任何画面。你仍可重新阅读说明，或退出应用。
          </p>
          <div className="first-run-actions">
            <IconButton
              icon={BookOpen}
              label="重新阅读说明"
              description="回到合法用途与隐私边界说明"
              onClick={onReopen}
            />
            <IconButton
              icon={LogOut}
              label="退出 Console"
              description="关闭应用，不配对也不显示任何画面"
              tone="danger"
              onClick={() => void exitConsole()}
            />
          </div>
          <p className="first-run-footnote">本机不会上传任何可识别用户或设备内容的数据。</p>
        </section>
      </div>
    );
  }

  return (
    <div className="first-run" role="dialog" aria-modal="true" aria-labelledby="first-run-title">
      <section className="first-run-card">
        <div className="first-run-head">
          <div className="first-run-badge">
            <img className="first-run-badge-img" src="/brand-mark.png" alt="" />
          </div>
          <div>
            <p className="first-run-kicker">静哨 QuietSentry · PC Console</p>
            <h1 id="first-run-title">首次启动与合法用途确认</h1>
          </div>
        </div>

        <p className="first-run-lead">
          静哨用于在你拥有或已获明确授权的场所，查看由本人设备提供的实时画面与事件记录。它不提供隐蔽录制、远程窥视或规避同意的能力。
        </p>

        <div className="first-run-grid">
          <article>
            <span className="first-run-icon"><Icon name="monitor" /></span>
            <h2>产品用途</h2>
            <p>局域网内查看已配对 Android 摄像头的实时画面、事件与快照，仅限合法安防、看护与个人财产保护。</p>
          </article>
          <article>
            <span className="first-run-icon"><Icon name="eyeOff" /></span>
            <h2>隐私边界</h2>
            <p>不采集键盘、屏幕、通讯录或位置轨迹；不默认开启遥测；P0 不发送可识别用户或设备内容的外部分析数据。</p>
          </article>
          <article>
            <span className="first-run-icon"><Icon name="lock" /></span>
            <h2>本地存储</h2>
            <p>配置、事件索引与缓存保存在本机 <code>%APPDATA%\com.quietsentry.console</code>；配对令牌只进入 Windows 凭据保护存储。</p>
          </article>
          <article>
            <span className="first-run-icon"><Icon name="camera" /></span>
            <h2>你的责任</h2>
            <p>拍摄他人须取得知情同意；不得用于偷拍、骚扰、歧视性监控或任何违法用途。Owner 可暂停采集，恢复必须在 Android 本机确认。</p>
          </article>
        </div>

        <label className="first-run-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>我已阅读上述说明，并确认仅将本产品用于合法、经授权的用途。</span>
        </label>

        <div className="first-run-actions">
          {/* 合法用途确认属于安全关键操作，保留明确文字，避免纯图标误点。 */}
          <button className="button ghost" type="button" onClick={onDecline}>
            <ShieldX size={17} aria-hidden="true" />
            拒绝并退出
          </button>
          <button className="button primary" type="button" disabled={!confirmed} onClick={onAccept}>
            <ShieldCheck size={17} aria-hidden="true" />
            确认并进入工作台
          </button>
        </div>

        <p className="first-run-footnote">确认结果仅保存在本机；清除应用数据后会再次显示本页。</p>
      </section>
    </div>
  );
}
