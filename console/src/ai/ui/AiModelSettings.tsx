import { useState } from "react";
import { CloudUpload, Save } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import { ACTION_COPY } from "../../ui/actions";
import { describeActiveModel, loadModels, persistModels, upsertModel } from "../modelConfig";
import { evaluateBudget, formatCny, loadBudgetConfig, saveBudgetConfig, type AiBudgetConfig } from "../budget";
import type { ModelHealthTracker } from "../modelHealth";
import type { AiAuditLog } from "../auditLog";
import type { AiModel } from "../types";

export interface AiModelSettingsProps {
  /** 保存后通知 App 刷新模型标签；运行时每次调用仍会重新读取。 */
  onSaved?: (models: AiModel[]) => void;
  /** 用最新真机画面做一次真实的云端连通性测试（需逐次授权）。 */
  onTestCloud?: (modelId: string) => void;
  testResult?: string | null;
  testing?: boolean;
  /** 真实成本台账（T09072）：展示今日/本月用量与预估费用。 */
  auditLog?: AiAuditLog;
  /** 模型健康/延迟统计（T09072）；缺省显示尚未调用。 */
  modelHealth?: ModelHealthTracker;
  /** 保存预算后通知外部（可选）。 */
  onBudgetSaved?: (budget: AiBudgetConfig) => void;
}

interface CloudForm {
  id: string;
  baseUrl: string;
  model: string;
  maxImages: number;
  pricePer1kCny: number;
  enabled: boolean;
}

function initialForm(models: AiModel[]): CloudForm {
  const cloud = models.find((item) => item.privacy === "cloud");
  return {
    id: cloud?.id ?? "cloud-agnes",
    baseUrl: cloud?.baseUrl ?? "https://apihub.agnes-ai.cn/v1",
    model: cloud?.model ?? "agnes-3.0-flash",
    maxImages: cloud?.capabilities.maxImages ?? 4,
    pricePer1kCny: cloud?.pricePer1kCny ?? 0.002,
    enabled: cloud?.enabled ?? true,
  };
}

function toModel(form: CloudForm): AiModel {
  return {
    id: form.id.trim(),
    kind: "vlm",
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    privacy: "cloud",
    capabilities: {
      vision: true,
      tools: false,
      jsonMode: true,
      maxImages: Math.max(1, Math.min(8, Math.round(form.maxImages))),
      contextTokens: 8192,
    },
    enabled: form.enabled,
    pricePer1kCny: Math.max(0, Number(form.pricePer1kCny) || 0),
  };
}

/** 设置页“AI 模型与隐私”：配置 OpenAI 兼容云端点，保存后云端调用按场景逐次授权。 */
export function AiModelSettings(props: AiModelSettingsProps) {
  const [models, setModels] = useState<AiModel[]>(() => loadModels());
  const [form, setForm] = useState<CloudForm>(() => initialForm(models));
  const [message, setMessage] = useState<string | null>(null);
  const [budget, setBudget] = useState<AiBudgetConfig>(() => loadBudgetConfig());
  const [budgetMessage, setBudgetMessage] = useState<string | null>(null);

  const saveBudget = () => {
    if (
      !Number.isFinite(budget.dailyCny) ||
      budget.dailyCny < 0 ||
      !Number.isFinite(budget.monthlyCny) ||
      budget.monthlyCny < 0
    ) {
      setBudgetMessage("预算需为不小于 0 的数字（0 表示不限制）");
      return;
    }
    const saved = saveBudgetConfig(budget);
    setBudget(saved);
    props.onBudgetSaved?.(saved);
    setBudgetMessage("已保存每日/每月成本上限；超限时仅停止云调用，本地模型与监控录像保留。");
  };

  const now = Date.now();
  const todaySpent = props.auditLog?.spentToday(undefined, now) ?? 0;
  const monthSpent = props.auditLog?.spentThisMonth(undefined, now) ?? 0;
  const budgetStatus = evaluateBudget({
    dailyLimitCny: budget.dailyCny,
    monthlyLimitCny: budget.monthlyCny,
    dailySpentCny: todaySpent,
    monthlySpentCny: monthSpent,
    estimatedCostCny: 0,
  });
  const health = props.modelHealth?.snapshot(models.map((item) => item.id)) ?? [];

  const save = () => {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(form.id.trim())) {
      setMessage("模型标识只能包含字母、数字、点、下划线或连字符（1–64）");
      return;
    }
    if (!/^https:\/\//i.test(form.baseUrl.trim())) {
      setMessage("云端模型必须使用 HTTPS 端点");
      return;
    }
    if (!form.model.trim()) {
      setMessage("请填写模型名称");
      return;
    }
    const next = upsertModel(models, toModel(form));
    persistModels(next);
    setModels(next);
    props.onSaved?.(next);
    setMessage(`已保存云模型 ${form.id.trim()}；场景选择“允许云”后，每次上传前仍会逐次确认。`);
  };

  const toggle = (id: string) => {
    const next = models.map((item) => (item.id === id ? { ...item, enabled: !item.enabled } : item));
    persistModels(next);
    setModels(next);
    props.onSaved?.(next);
  };

  const cloud = models.find((item) => item.privacy === "cloud");

  return (
    <section className="panel settings-card ai-model-settings" aria-labelledby="aiModelSettingsTitle">
      <h2 id="aiModelSettingsTitle">AI 模型与隐私</h2>
      <p>
        默认本地优先；云模型只处理用户逐次授权的事件帧，发送前按场景裁剪/模糊，不含音频。
        当前生效：{describeActiveModel(models)}。
      </p>
      <div className="ai-model-list">
        {models.map((item) => (
          <label key={item.id} className="ai-model-row">
            <input type="checkbox" checked={item.enabled} onChange={() => toggle(item.id)} />
            <span className="ai-model-id">{item.id}</span>
            <span className={`badge ${item.privacy === "cloud" ? "warn" : "ok"}`}>
              {item.privacy === "cloud" ? "云端" : "本地"}
            </span>
            <span className="ai-muted">{item.model}</span>
            <span className="ai-model-endpoint">{item.baseUrl}</span>
          </label>
        ))}
      </div>

      <h3>模型健康、延迟与成本</h3>
      <div className="ai-health-list" aria-label="模型健康与延迟">
        {models.map((item) => {
          const snap = health.find((entry) => entry.modelId === item.id);
          const status = snap?.status ?? "unknown";
          const label = status === "healthy" ? "健康" : status === "degraded" ? "异常/需关注" : "尚未调用";
          const latency =
            snap?.avgLatencyMs != null
              ? `${Math.round(snap.avgLatencyMs)} ms（平均）`
              : snap?.probeLatencyMs != null
                ? `${Math.round(snap.probeLatencyMs)} ms（探测）`
                : "未采样";
          return (
            <div key={item.id} className="ai-health-row">
              <strong>{item.id}</strong>
              <span className={`badge ${status === "healthy" ? "ok" : status === "degraded" ? "warn" : ""}`}>{label}</span>
              <span className="ai-muted">延迟：{latency}</span>
              {snap && snap.calls > 0 && (
                <span className="ai-muted">
                  调用 {snap.calls} 次 · 成功率 {Math.round((snap.successRate ?? 0) * 100)}%
                </span>
              )}
              {snap?.lastErrorCode && <span className="ai-muted">最近错误：{snap.lastErrorCode}</span>}
            </div>
          );
        })}
      </div>

      <h3>云成本预算与用量（每日 / 每月）</h3>
      <div className="ai-model-form">
        <label className="field">
          <span>每日成本上限（元，0 = 不限制）</span>
          <input
            className="input"
            type="number"
            min={0}
            step={0.01}
            aria-label="每日成本上限"
            value={budget.dailyCny}
            onChange={(event) => setBudget({ ...budget, dailyCny: Number(event.target.value) })}
          />
        </label>
        <label className="field">
          <span>每月成本上限（元，0 = 不限制）</span>
          <input
            className="input"
            type="number"
            min={0}
            step={0.01}
            aria-label="每月成本上限"
            value={budget.monthlyCny}
            onChange={(event) => setBudget({ ...budget, monthlyCny: Number(event.target.value) })}
          />
        </label>
      </div>
      <div className="dialog-actions start">
        <IconButton
          icon={Save}
          label="保存预算"
          description="保存每日/每月云成本上限到本地"
          onClick={saveBudget}
        />
      </div>
      {budgetMessage && (
        <p className="notice" role="status">
          {budgetMessage}
        </p>
      )}
      <div className="notice" role="status">
        今日用量 {formatCny(todaySpent)} / {budget.dailyCny > 0 ? formatCny(budget.dailyCny) : "不限制"}；本月用量{" "}
        {formatCny(monthSpent)} / {budget.monthlyCny > 0 ? formatCny(budget.monthlyCny) : "不限制"}。费用按模型估价估算，超限停止云调用并保留本地。
      </div>
      {!budgetStatus.allowed && (
        <div
          className="notice danger"
          role="alert"
          data-budget-status={budgetStatus.scope}
        >
          {budgetStatus.message ?? "AI 云预算已达上限"}（超限仅停止云调用，本地模型与监控录像保留）
        </div>
      )}

      <h3>云端模型（OpenAI 兼容）</h3>
      <div className="ai-model-form">
        <label className="field">
          <span>模型标识</span>
          <input
            className="input"
            value={form.id}
            onChange={(event) => setForm({ ...form, id: event.target.value })}
            placeholder="cloud-agnes"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>Base URL</span>
          <input
            className="input"
            value={form.baseUrl}
            onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
            placeholder="https://apihub.agnes-ai.cn/v1"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>模型名称</span>
          <input
            className="input"
            value={form.model}
            onChange={(event) => setForm({ ...form, model: event.target.value })}
            placeholder="agnes-3.0-flash"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>每次最多图片数</span>
          <input
            className="input"
            type="number"
            min={1}
            max={8}
            value={form.maxImages}
            onChange={(event) => setForm({ ...form, maxImages: Number(event.target.value) })}
          />
        </label>
        <label className="field">
          <span>每 1k tokens 估价（元）</span>
          <input
            className="input"
            type="number"
            min={0}
            step={0.001}
            value={form.pricePer1kCny}
            onChange={(event) => setForm({ ...form, pricePer1kCny: Number(event.target.value) })}
          />
        </label>
        <label className="ai-check">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
          />
          启用该云模型（仍需场景策略允许云 + 每次上传确认）
        </label>
      </div>
      <div className="dialog-actions start">
        <IconButton
          icon={Save}
          label={ACTION_COPY.aiSaveModel.label}
          description={ACTION_COPY.aiSaveModel.description}
          tone="primary"
          disabled={props.testing}
          onClick={save}
        />
        <IconButton
          icon={CloudUpload}
          label={ACTION_COPY.aiTestCloud.label}
          description={ACTION_COPY.aiTestCloud.description}
          busy={props.testing}
          disabled={!cloud?.enabled}
          onClick={() => props.onTestCloud?.(cloud?.id ?? form.id.trim())}
        />
      </div>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {props.testResult && (
        <p className="notice" role="status">
          云端测试结果：{props.testResult}
        </p>
      )}
      <p className="settings-meta">
        密钥在下方“AI 模型密钥”卡里按同一模型标识保存；测试按钮会先弹出本次上传确认。
      </p>
    </section>
  );
}
