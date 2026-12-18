import { useMemo, useState } from "react";
import { Copy, KeyRound, RefreshCw, ShieldOff, Trash2 } from "lucide-react";
import { defaultAiStorage } from "../persistence";
import {
  LocalReadonlyApi,
  localApiDocs,
  type LocalApiSnapshot,
} from "../localApi";

export interface AiLocalApiSettingsProps {
  api?: LocalReadonlyApi;
  onEvent?: (action: string, detail: string) => void;
}

/** 设置页「本地只读 API」：默认关闭、开启二次确认、token 仅显示一次、可撤销与查看审计。 */
export function AiLocalApiSettings({ api: providedApi, onEvent }: AiLocalApiSettingsProps) {
  const [api] = useState(() => providedApi ?? new LocalReadonlyApi({ storage: defaultAiStorage() }));
  const [snapshot, setSnapshot] = useState<LocalApiSnapshot>(() => api.snapshot());
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [label, setLabel] = useState("Home Assistant");
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [issuedFingerprint, setIssuedFingerprint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => setSnapshot(api.snapshot());
  const docs = useMemo(() => localApiDocs(), []);
  const { config } = snapshot;

  const enable = () => {
    try {
      api.setEnabled(true, { confirmed: true });
      setConfirmEnable(false);
      setError(null);
      refresh();
      onEvent?.("本地API开启", "二次确认后开启，仅局域网/自组网");
    } catch (err) {
      setError(err instanceof Error ? err.message : "开启失败");
    }
  };

  const disable = () => {
    api.setEnabled(false);
    setIssuedToken(null);
    setIssuedFingerprint(null);
    refresh();
    onEvent?.("本地API关闭", "已撤销全部 token");
  };

  const generate = async () => {
    try {
      const { token, record } = await api.issueToken(label);
      setIssuedToken(token);
      setIssuedFingerprint(record.fingerprint);
      setError(null);
      refresh();
      onEvent?.("本地API生成token", `指纹 ${record.fingerprint}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成失败");
    }
  };

  const revoke = (id: string, fingerprint: string) => {
    api.revokeToken(id);
    setSnapshot(api.snapshot());
    setIssuedToken(null);
    onEvent?.("本地API撤销token", `指纹 ${fingerprint}`);
  };

  const revokeAll = () => {
    const count = api.revokeAll();
    setIssuedToken(null);
    setIssuedFingerprint(null);
    setSnapshot(api.snapshot());
    onEvent?.("本地API撤销全部token", `共 ${count} 个`);
  };

  return (
    <section className="panel settings-card ai-local-api" aria-labelledby="localApiTitle">
      <h2 id="localApiTitle">本地只读 API / 插件</h2>
      <p className="ai-muted">
        面向 Home Assistant / 自建系统：仅作辅助数据出口，默认关闭，只允许局域网/自组网；只读事件、观察、场景与设备状态。
        不提供写操作、设备控制、shell、文件系统或原始帧路径。
      </p>
      <p className="settings-meta">
        当前状态：{config.enabled ? `已开启（端口 ${config.port}）` : "已关闭（默认）"} · 写操作：
        {config.writeEnabled ? "开启" : "关闭（一律 403）"}
      </p>

      {!config.enabled && !confirmEnable && (
        <button type="button" className="btn primary" onClick={() => setConfirmEnable(true)}>
          开启本地 API
        </button>
      )}
      {!config.enabled && confirmEnable && (
        <div className="notice" role="alertdialog" aria-label="确认开启本地 API">
          <p>
            开启后本机将在局域网/自组网内提供只读接口；需生成 token 后调用方才能访问。请确认你信任所在局域网，并了解关闭时全部
            token 立即失效。
          </p>
          <div className="ai-row">
            <button type="button" className="btn primary" onClick={enable}>
              确认开启
            </button>
            <button type="button" className="btn secondary" onClick={() => setConfirmEnable(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      {config.enabled && (
        <div className="ai-row">
          <button type="button" className="btn secondary" onClick={disable}>
            <ShieldOff size={14} aria-hidden="true" /> 关闭并撤销全部 token
          </button>
          <button type="button" className="btn secondary" onClick={refresh}>
            <RefreshCw size={14} aria-hidden="true" /> 刷新
          </button>
        </div>
      )}

      {error && <p className="ai-errors" role="alert">{error}</p>}

      {config.enabled && (
        <div className="ai-local-api-tokens">
          <h3>Token 管理</h3>
          <div className="ai-row">
            <input
              type="text"
              aria-label="Token 标签"
              maxLength={40}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="例如 Home Assistant"
            />
            <button type="button" className="btn primary" onClick={() => void generate()}>
              <KeyRound size={14} aria-hidden="true" /> 生成只读 token
            </button>
          </div>
          {issuedToken && (
            <div className="notice" role="status">
              <p>
                请立即保存，明文只显示这一次（指纹 {issuedFingerprint}）：
              </p>
              <code className="ai-local-api-token">{issuedToken}</code>
              <button
                type="button"
                className="btn secondary"
                onClick={() => void navigator.clipboard?.writeText(issuedToken)}
              >
                <Copy size={14} aria-hidden="true" /> 复制
              </button>
            </div>
          )}
          {snapshot.tokens.length === 0 ? (
            <p className="ai-muted">尚未生成 token。</p>
          ) : (
            <ul className="ai-local-api-token-list">
              {snapshot.tokens.map((token) => (
                <li key={token.id}>
                  <span>
                    {token.label} · 指纹 {token.fingerprint} · {token.role === "owner" ? "Owner" : "只读"} · 调用{" "}
                    {token.requestCount} 次 · {token.revokedAt ? "已撤销" : "有效"}
                  </span>
                  {!token.revokedAt && (
                    <button
                      type="button"
                      className="btn secondary"
                      onClick={() => revoke(token.id, token.fingerprint)}
                    >
                      <Trash2 size={14} aria-hidden="true" /> 撤销
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn secondary" onClick={revokeAll}>
            一键撤销全部 token
          </button>

          <h3>调用审计</h3>
          {snapshot.audit.length === 0 ? (
            <p className="ai-muted">暂无调用记录。</p>
          ) : (
            <ul className="ai-local-api-audit">
              {snapshot.audit
                .slice(-20)
                .reverse()
                .map((entry) => (
                  <li key={entry.id}>
                    {new Date(entry.at).toLocaleString("zh-CN", { hour12: false })} · {entry.method} {entry.path} ·{" "}
                    {entry.status} · {entry.durationMs}ms · 指纹 {entry.tokenFingerprint}
                    {entry.reason ? ` · ${entry.reason}` : ""}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      <details>
        <summary>接口说明与 Home Assistant 示例</summary>
        <pre className="ai-local-api-docs">{docs}</pre>
      </details>
    </section>
  );
}