import { useMemo, useState } from "react";
import type { AiEvent, PrivacyPolicy, SceneRule, Severity } from "../types";
import { compileScene, validateSceneRule } from "../sceneCompiler";
import { dryRunScene } from "../dryRun";
import type { DryRunResult } from "../dryRun";

export interface SceneEditorProps {
  devices: Array<{ id: string; name: string }>;
  scene?: SceneRule;
  /** 最近事件用于试运行；不传则仅提示无数据。 */
  events?: AiEvent[];
  onSave: (scene: SceneRule) => void;
}

const SEVERITIES: Array<{ value: Severity; label: string }> = [
  { value: "watch", label: "关注" },
  { value: "urgent", label: "紧急" },
  { value: "info", label: "仅记录" },
];

const POLICIES: Array<{ value: PrivacyPolicy; label: string }> = [
  { value: "local_only", label: "仅本地（画面不出局域网）" },
  { value: "local_preferred", label: "本地优先，失败时可云" },
  { value: "cloud_allowed", label: "允许云端（需逐次授权）" },
];

function toggle(list: number[], value: number): number[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value].sort((a, b) => a - b);
}

/** 场景编辑器：一句话生成草稿 → 区域/时间/灵敏度可调 → 试运行 → 保存确认。 */
export function SceneEditor({ devices, scene, events = [], onSave }: SceneEditorProps) {
  const [sentence, setSentence] = useState(scene?.instruction ?? "");
  const [cameraId, setCameraId] = useState(scene?.cameraId ?? devices[0]?.id ?? "");
  const [draft, setDraft] = useState<SceneRule | null>(scene ?? null);
  const [questions, setQuestions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [saved, setSaved] = useState(false);

  const validation = useMemo(() => (draft ? validateSceneRule(draft) : null), [draft]);

  const compile = () => {
    const result = compileScene({ text: sentence, cameraId, scenes: scene ? [scene] : [] });
    setDry(null);
    setSaved(false);
    if (result.status === "rejected") {
      setDraft(null);
      setQuestions([]);
      setError(result.rejection?.message ?? "这个场景不被允许");
      return;
    }
    setError(null);
    setQuestions(result.questions);
    setDraft(result.draft ?? null);
  };

  const patch = (next: Partial<SceneRule>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
    setSaved(false);
  };

  const runDry = () => {
    if (!draft) return;
    setDry(dryRunScene({ scene: draft, events }));
  };

  const save = () => {
    if (!draft || !validation?.ok) return;
    onSave({ ...draft, enabled: true, updatedAt: Date.now() });
    setSaved(true);
  };

  return (
    <section className="ai-card ai-scene-editor" aria-label="AI 场景编辑器">
      <header className="ai-card-head">
        <h2>场景编辑器</h2>
        <span className="ai-muted">一句话描述，生成可审阅的规则草稿</span>
      </header>

      <label className="ai-field">
        <span>你想让 AI 关注什么？</span>
        <textarea
          rows={3}
          value={sentence}
          placeholder="例如：晚上宝宝在婴儿床醒来超过60秒就提醒我，并录像"
          onChange={(event) => setSentence(event.target.value)}
        />
      </label>
      <div className="ai-row">
        <label className="ai-field ai-field-inline">
          <span>摄像头</span>
          <select value={cameraId} onChange={(event) => setCameraId(event.target.value)}>
            <option value="">请选择</option>
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="ai-btn ai-btn-primary" onClick={compile} disabled={!sentence.trim()}>
          生成草稿
        </button>
      </div>

      {error && (
        <p className="ai-alert ai-alert-danger" role="alert">
          {error}
        </p>
      )}
      {questions.length > 0 && (
        <ul className="ai-questions">
          {questions.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      )}

      {draft && (
        <div className="ai-draft">
          <div className="ai-row">
            <label className="ai-field ai-field-inline">
              <span>名称</span>
              <input value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
            </label>
            <label className="ai-field ai-field-inline">
              <span>级别</span>
              <select
                value={draft.decision.severityMap[draft.decision.alertWhen[0]] ?? "watch"}
                onChange={(event) =>
                  patch({
                    decision: {
                      ...draft.decision,
                      severityMap: Object.fromEntries(
                        draft.decision.alertWhen.map((label) => [label, event.target.value as Severity]),
                      ),
                    },
                  })
                }
              >
                {SEVERITIES.map((severity) => (
                  <option key={severity.value} value={severity.value}>
                    {severity.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="ai-instruction">复核指令：{draft.instruction}</p>

          <div className="ai-field">
            <span>关注区域（4×3 网格，区域外不送模型）</span>
            <div className="ai-grid" role="group" aria-label="关注区域">
              {Array.from({ length: 12 }, (_, cell) => (
                <button
                  key={cell}
                  type="button"
                  aria-label={`区域 ${cell}`}
                  aria-pressed={draft.gate.zoneGrid.includes(cell)}
                  className={`ai-grid-cell ${draft.gate.zoneGrid.includes(cell) ? "is-on" : ""}`}
                  onClick={() => patch({ gate: { ...draft.gate, zoneGrid: toggle(draft.gate.zoneGrid, cell) } })}
                />
              ))}
            </div>
          </div>

          <div className="ai-row">
            <label className="ai-field ai-field-inline">
              <span>灵敏度（{draft.gate.minConfidence.toFixed(2)}）</span>
              <input
                type="range"
                min={0.2}
                max={0.9}
                step={0.05}
                value={draft.gate.minConfidence}
                onChange={(event) => patch({ gate: { ...draft.gate, minConfidence: Number(event.target.value) } })}
              />
            </label>
            <label className="ai-field ai-field-inline">
              <span>冷却（秒）</span>
              <input
                type="number"
                min={0}
                max={86400}
                value={draft.decision.cooldownSec}
                onChange={(event) =>
                  patch({ decision: { ...draft.decision, cooldownSec: Number(event.target.value) } })
                }
              />
            </label>
            <label className="ai-field ai-field-inline">
              <span>保留（天）</span>
              <input
                type="number"
                min={1}
                max={30}
                value={draft.privacy.retainDays}
                onChange={(event) =>
                  patch({ privacy: { ...draft.privacy, retainDays: Number(event.target.value) } })
                }
              />
            </label>
          </div>

          <label className="ai-field">
            <span>模型策略</span>
            <select
              value={draft.privacy.modelPolicy}
              onChange={(event) =>
                patch({ privacy: { ...draft.privacy, modelPolicy: event.target.value as PrivacyPolicy } })
              }
            >
              {POLICIES.map((policy) => (
                <option key={policy.value} value={policy.value}>
                  {policy.label}
                </option>
              ))}
            </select>
          </label>

          <div className="ai-row ai-row-between">
            <button type="button" className="ai-btn" onClick={runDry}>
              试运行最近 24 小时
            </button>
            <button type="button" className="ai-btn ai-btn-primary" onClick={save} disabled={!validation?.ok}>
              保存并启用
            </button>
          </div>

          {dry && (
            <div className="ai-dry">
              <strong>试运行结果</strong>
              <span>
                事件 {dry.totalEvents} 条 · 命中 {dry.matched} 条 · 预计告警 {dry.estimatedAlerts} 次
              </span>
              {dry.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}
          {validation && !validation.ok && (
            <ul className="ai-errors">
              {validation.errors.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {saved && (
            <p className="ai-ok" role="status">
              已保存并启用；可在告警里验证效果。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
