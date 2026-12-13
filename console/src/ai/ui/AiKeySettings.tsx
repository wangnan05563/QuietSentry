import { useEffect, useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import { ACTION_COPY } from "../../ui/actions";
import { createDefaultVault, hasModelKey, removeModelKey, storeModelKey, validateAiKey } from "../keyStore";

type KeyState = "checking" | "present" | "missing";

/** 设置页 AI 密钥：写入/轮换 Windows Credential Manager；云调用时按模型标识回读。 */
export function AiKeySettings() {
  const [vault] = useState(() => createDefaultVault());
  const [modelId, setModelId] = useState("cloud-agnes");
  const [key, setKey] = useState("");
  const [state, setState] = useState<KeyState>("checking");
  const [message, setMessage] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"save" | "remove" | null>(null);

  const refresh = async () => {
    try {
      const present = await hasModelKey(vault, modelId.trim());
      setState(present ? "present" : "missing");
      setMessage((current) => (current?.startsWith("读取失败") ? null : current));
    } catch (error) {
      setState("missing");
      setMessage(`读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  useEffect(() => {
    setState("checking");
    void refresh();
    // modelId 改变时只刷新状态，不触碰已输入密钥。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId]);

  const save = async () => {
    const check = validateAiKey(key);
    if (!check.ok) {
      setMessage(check.reason ?? "密钥不合法");
      return;
    }
    setBusyAction("save");
    try {
      await storeModelKey(vault, modelId.trim(), key);
      setKey("");
      setState("present");
      setMessage("已写入 Windows Credential Manager；密钥不会进入日志或 SQLite。");
    } catch (error) {
      setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const remove = async () => {
    setBusyAction("remove");
    try {
      const removed = await removeModelKey(vault, modelId.trim());
      setState("missing");
      setMessage(removed ? "已删除该模型的密钥。" : "该模型没有已保存的密钥。");
    } catch (error) {
      setMessage(`删除失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section className="panel settings-card ai-key-settings" aria-labelledby="aiKeySettingsTitle">
      <h2 id="aiKeySettingsTitle">AI 模型密钥</h2>
      <p>密钥只写入 Windows Credential Manager / DPAPI，不写 localStorage、SQLite、日志或崩溃报告；仅在云调用前按模型标识回读。</p>
      <div className="ai-key-status" role="status" aria-live="polite">
        <span className={`badge ${state === "present" ? "ok" : state === "checking" ? "" : "warn"}`}>
          {state === "present" ? "已安全保存" : state === "checking" ? "检查中" : "未配置"}
        </span>
        <span>模型：{modelId.trim() || "未填写"}</span>
      </div>
      <label className="field">
        <span>模型标识</span>
        <input
          className="input"
          value={modelId}
          onChange={(event) => setModelId(event.target.value)}
          placeholder="cloud-agnes"
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span>API Key</span>
        <input
          className="input"
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="保存后输入框会清空"
          autoComplete="off"
        />
      </label>
      <div className="dialog-actions start">
        <IconButton
          icon={KeyRound}
          label={ACTION_COPY.aiSaveKey.label}
          description={ACTION_COPY.aiSaveKey.description}
          tone="primary"
          busy={busyAction === "save"}
          disabled={busyAction === "remove" || !key.trim()}
          onClick={() => void save()}
        />
        <IconButton
          icon={Trash2}
          label={ACTION_COPY.aiDeleteKey.label}
          description={ACTION_COPY.aiDeleteKey.description}
          tone="danger"
          busy={busyAction === "remove"}
          disabled={busyAction === "save" || state !== "present"}
          onClick={() => void remove()}
        />
      </div>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <p className="settings-meta">密钥失效或被轮换时，在这里重新保存即可覆盖旧值；无需修改场景。</p>
    </section>
  );
}
