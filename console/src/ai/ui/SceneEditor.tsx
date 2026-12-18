import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { CalendarPlus, FlaskConical, History, Pause, Save, Shapes, Trash2, Undo2, WandSparkles } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import type { AiEvent, PrivacyPolicy, ScenePolygon, ScenePolygonPoint, SceneRule, Severity } from "../types";
import {
  compileScene,
  confidenceForSensitivity,
  sensitivityForConfidence,
  validateSceneRule,
} from "../sceneCompiler";
import { listSceneVersions, rollbackScene } from "../sceneStore";
import { dryRunScene } from "../dryRun";
import type { DryRunResult } from "../dryRun";
import {
  SCENE_TEMPLATES,
  buildSceneTemplate,
  capabilityBoundaryForScene,
  type SceneTemplateId,
} from "../sceneTemplates";

export interface SceneEditorProps {
  devices: Array<{ id: string; name: string }>;
  scene?: SceneRule;
  /** 场景卡列表；不传时只编辑 scene。 */
  scenes?: SceneRule[];
  /** 最近事件用于试运行；不传则仅提示无数据。 */
  events?: AiEvent[];
  onSelectScene?: (sceneId: string) => void;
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

const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

/** 场景编辑器：场景卡 → 一句话/模板生成草稿 → 区域/时间/动作可调 → 试运行 → 保存确认。 */
export function SceneEditor({ devices, scene, scenes = [], events = [], onSelectScene, onSave }: SceneEditorProps) {
  const [sentence, setSentence] = useState(scene?.instruction ?? "");
  const [cameraId, setCameraId] = useState(scene?.cameraId ?? devices[0]?.id ?? "");
  const [draft, setDraft] = useState<SceneRule | null>(scene ?? null);
  const [questions, setQuestions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [polygonDrawing, setPolygonDrawing] = useState(false);
  const [polygonPoints, setPolygonPoints] = useState<ScenePolygonPoint[]>([]);
  const [versions, setVersions] = useState(() => (scene ? listSceneVersions(scene.sceneId) : []));

  useEffect(() => {
    setVersions(scene ? listSceneVersions(scene.sceneId) : []);
  }, [scene, saved]);

  useEffect(() => {
    setDraft(scene ?? null);
    setSentence(scene?.instruction ?? "");
    setCameraId(scene?.cameraId ?? devices[0]?.id ?? "");
    setQuestions([]);
    setError(null);
    setDry(null);
    setSaved(false);
  }, [scene]);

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

  const applyTemplate = (id: SceneTemplateId) => {
    const next = buildSceneTemplate(id, {
      cameraId,
      existing: scenes.length ? scenes : scene ? [scene] : [],
    });
    setDraft(next);
    setSentence(next.instruction);
    setQuestions([]);
    setError(null);
    setDry(null);
    setSaved(false);
  };

  const updateSchedule = (index: number, next: Partial<SceneRule["trigger"]["schedule"][number]>) => {
    if (!draft) return;
    patch({
      trigger: {
        ...draft.trigger,
        schedule: draft.trigger.schedule.map((window, current) =>
          current === index ? { ...window, ...next } : window,
        ),
      },
    });
  };

  const toggleDay = (index: number, day: number) => {
    if (!draft) return;
    const window = draft.trigger.schedule[index];
    if (!window) return;
    const days = window.days.includes(day)
      ? window.days.filter((item) => item !== day)
      : [...window.days, day].sort((a, b) => a - b);
    updateSchedule(index, { days });
  };

  const toggleAction = (type: "notification" | "snapshot" | "voice", enabled: boolean) => {
    if (!draft) return;
    const actions = draft.actions.filter((action) => action.type !== type);
    if (enabled) {
      if (type === "notification") actions.unshift({ type, severity: "watch" });
      if (type === "snapshot") actions.push({ type, retainDays: draft.privacy.retainDays });
      if (type === "voice") actions.push({ type, text: "请注意安全" });
    }
    patch({ actions });
  };

  const runDry = () => {
    if (!draft) return;
    setDry(dryRunScene({ scene: draft, events }));
  };

  const addPolygonPoint = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    setPolygonPoints((current) => [...current, { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }]);
  };

  const finishPolygon = () => {
    if (!draft || polygonPoints.length < 3) return;
    const polygons = draft.gate.polygons ?? [];
    const nextPolygon: ScenePolygon = {
      id: `poly-${Date.now()}-${polygons.length + 1}`,
      name: `自定义区域 ${polygons.length + 1}`,
      points: polygonPoints,
    };
    patch({ gate: { ...draft.gate, polygons: [...polygons, nextPolygon] } });
    setPolygonPoints([]);
    setPolygonDrawing(false);
  };

  const removePolygon = (id: string) => {
    if (!draft) return;
    patch({ gate: { ...draft.gate, polygons: (draft.gate.polygons ?? []).filter((item) => item.id !== id) } });
  };

  const rollbackTo = (version: number) => {
    if (!draft) return;
    const restored = rollbackScene(draft.sceneId, version, draft.version);
    if (!restored) return;
    onSave(restored);
    setDraft(restored);
    setSaved(true);
    setDry(null);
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

      {scenes.length > 0 && (
        <div className="ai-scene-cards" role="list" aria-label="场景卡列表">
          {scenes.map((item) => (
            <button
              key={item.sceneId}
              type="button"
              role="listitem"
              className={`ai-scene-card ${item.sceneId === draft?.sceneId ? "is-active" : ""}`}
              onClick={() => onSelectScene?.(item.sceneId)}
            >
              <strong>{item.name}</strong>
              <span>
                {devices.find((device) => device.id === item.cameraId)?.name ?? item.cameraId}
                {item.enabled ? " · 已启用" : " · 未启用"} · v{item.version}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="ai-template-row" role="group" aria-label="场景模板快速填充">
        <span className="ai-muted">模板快速填充：</span>
        {SCENE_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            className="ai-chip"
            title={template.hint}
            onClick={() => applyTemplate(template.id)}
          >
            {template.label}
          </button>
        ))}
      </div>
      {draft?.template && (
        <p className="notice ai-capability-boundary" role="note">
          能力边界：{capabilityBoundaryForScene(draft)}
        </p>
      )}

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
        <IconButton
          icon={WandSparkles}
          label="生成草稿"
          description="按一句话描述生成可审阅的场景规则草稿"
          tone="primary"
          disabled={!sentence.trim()}
          onClick={compile}
        />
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
            <div className="ai-polygon-editor">
              <div className="ai-row">
                <IconButton
                  icon={Shapes}
                  label={polygonDrawing ? "取消绘制多边形" : "绘制多边形区域"}
                  description="在预览画面上依次点击顶点，至少 3 点后完成；用于不规则关注区域"
                  size="sm"
                  tone="ghost"
                  onClick={() => {
                    setPolygonDrawing((current) => !current);
                    setPolygonPoints([]);
                  }}
                />
                <span className="ai-muted">多边形区域（{(draft.gate.polygons ?? []).length}）</span>
              </div>
              {polygonDrawing && (
                <div className="ai-polygon-draw">
                  <svg
                    className="ai-poly-canvas"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    role="img"
                    aria-label="多边形绘制画布"
                    onClick={addPolygonPoint}
                  >
                    <polygon
                      points={polygonPoints.map((point) => `${point.x * 100},${point.y * 100}`).join(" ")}
                      className="ai-poly-shape"
                    />
                    {polygonPoints.map((point, index) => (
                      <circle key={index} cx={point.x * 100} cy={point.y * 100} r={1.8} className="ai-poly-point" />
                    ))}
                  </svg>
                  <div className="ai-row">
                    <span className="ai-muted">已点 {polygonPoints.length} 个顶点（{polygonPoints.map((p) => `${Math.round(p.x * 100)}%,${Math.round(p.y * 100)}%`).join(" ")}）</span>
                    <IconButton
                      icon={Undo2}
                      label="撤销上一点"
                      description="移除最后一个多边形顶点"
                      size="xs"
                      tone="ghost"
                      disabled={!polygonPoints.length}
                      onClick={() => setPolygonPoints((current) => current.slice(0, -1))}
                    />
                    <IconButton
                      icon={Shapes}
                      label="完成多边形"
                      description="将当前顶点保存为关注区域"
                      size="xs"
                      tone="primary"
                      disabled={polygonPoints.length < 3}
                      onClick={finishPolygon}
                    />
                  </div>
                </div>
              )}
              {(draft.gate.polygons ?? []).length > 0 && (
                <svg className="ai-poly-preview" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="已保存多边形区域">
                  {(draft.gate.polygons ?? []).map((polygon) => (
                    <polygon
                      key={polygon.id}
                      points={polygon.points.map((point) => `${point.x * 100},${point.y * 100}`).join(" ")}
                      className="ai-poly-shape"
                    />
                  ))}
                </svg>
              )}
              <ul className="ai-poly-list" aria-label="多边形区域列表">
                {(draft.gate.polygons ?? []).map((polygon) => (
                  <li key={polygon.id}>
                    <span>
                      {polygon.name} · {polygon.points.length} 个顶点
                    </span>
                    <IconButton
                      icon={Trash2}
                      label={`删除 ${polygon.name}`}
                      description="移除这个多边形关注区域"
                      size="xs"
                      tone="ghost"
                      onClick={() => removePolygon(polygon.id)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="ai-field">
            <span>触发事件</span>
            <div className="ai-row" role="group" aria-label="触发事件">
              {([
                ["human", "有人"],
                ["motion", "画面变化"],
                ["sound", "声音"],
              ] as const).map(([value, label]) => (
                <label key={value} className="ai-check">
                  <input
                    type="checkbox"
                    checked={draft.trigger.events.includes(value)}
                    onChange={() =>
                      patch({
                        trigger: {
                          ...draft.trigger,
                          events: draft.trigger.events.includes(value)
                            ? draft.trigger.events.filter((item) => item !== value)
                            : [...draft.trigger.events, value],
                        },
                      })
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="ai-field">
            <div className="ai-row ai-row-between">
              <span>
                时间计划
                <span className="ai-muted">（不添加则全天生效）</span>
              </span>
              <IconButton
                icon={CalendarPlus}
                label="添加时间段"
                description="为场景增加一个生效时间窗"
                size="sm"
                tone="ghost"
                onClick={() =>
                  patch({
                    trigger: {
                      ...draft.trigger,
                      schedule: [
                        ...draft.trigger.schedule,
                        { days: [1, 2, 3, 4, 5, 6, 7], start: "20:00", end: "07:00" },
                      ],
                    },
                  })
                }
              />
            </div>
            {draft.trigger.schedule.map((window, index) => (
              <div className="ai-schedule-row" key={index}>
                <div className="ai-day-row" role="group" aria-label={`时间段 ${index + 1} 星期`}>
                  {DAY_LABELS.map((label, dayIndex) => {
                    const day = dayIndex + 1;
                    return (
                      <button
                        key={label}
                        type="button"
                        className={`ai-day ${window.days.includes(day) ? "is-on" : ""}`}
                        aria-pressed={window.days.includes(day)}
                        aria-label={`周${label}`}
                        onClick={() => toggleDay(index, day)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="time"
                  aria-label={`时间段 ${index + 1} 开始`}
                  value={window.start}
                  onChange={(event) => updateSchedule(index, { start: event.target.value })}
                />
                <span>至</span>
                <input
                  type="time"
                  aria-label={`时间段 ${index + 1} 结束`}
                  value={window.end}
                  onChange={(event) => updateSchedule(index, { end: event.target.value })}
                />
                <IconButton
                  icon={Trash2}
                  label={`删除时间段 ${index + 1}`}
                  description="移除这个生效时间窗"
                  size="xs"
                  tone="ghost"
                  onClick={() =>
                    patch({
                      trigger: {
                        ...draft.trigger,
                        schedule: draft.trigger.schedule.filter((_, current) => current !== index),
                      },
                    })
                  }
                />
              </div>
            ))}
          </div>

          <div className="ai-row">
            <label className="ai-field ai-field-inline">
              <span>
                灵敏度（{draft.gate.sensitivity ?? sensitivityForConfidence(draft.gate.minConfidence)}/5）
              </span>
              <input
                type="range"
                min={1}
                max={5}
                step={1}
                aria-label="灵敏度档位 1 到 5"
                value={draft.gate.sensitivity ?? sensitivityForConfidence(draft.gate.minConfidence)}
                onChange={(event) => {
                  const level = Number(event.target.value);
                  patch({
                    gate: {
                      ...draft.gate,
                      sensitivity: level,
                      minConfidence: confidenceForSensitivity(level),
                    },
                  });
                }}
              />
              <select
                aria-label="灵敏度"
                value={draft.gate.sensitivity ?? sensitivityForConfidence(draft.gate.minConfidence)}
                onChange={(event) => {
                  const level = Number(event.target.value);
                  patch({
                    gate: {
                      ...draft.gate,
                      sensitivity: level,
                      minConfidence: confidenceForSensitivity(level),
                    },
                  });
                }}
              >
                {[1, 2, 3, 4, 5].map((level) => (
                  <option key={level} value={level}>
                    {level} 档（置信度门槛 {confidenceForSensitivity(level)}）
                  </option>
                ))}
              </select>
            </label>
            <label className="ai-field ai-field-inline">
              <span>冷却（30–1800 秒）</span>
              <input
                type="number"
                min={30}
                max={1800}
                value={draft.decision.cooldownSec}
                onChange={(event) =>
                  patch({ decision: { ...draft.decision, cooldownSec: Number(event.target.value) } })
                }
              />
            </label>
            {draft.decision.dwellSec !== undefined && (
              <label className="ai-field ai-field-inline">
                <span>徘徊时长（30–600 秒）</span>
                <input
                  type="number"
                  min={30}
                  max={600}
                  value={draft.decision.dwellSec}
                  onChange={(event) =>
                    patch({
                      decision: {
                        ...draft.decision,
                        dwellSec: Math.min(600, Math.max(30, Number(event.target.value) || 30)),
                      },
                    })
                  }
                />
              </label>
            )}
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

          <label className="ai-check">
            <input
              type="checkbox"
              aria-label="仅充电时启用 AI"
              checked={draft.chargeOnly ?? false}
              onChange={(event) => patch({ chargeOnly: event.target.checked })}
            />
            <span>仅充电时启用 AI（使用电池时不读取画面）</span>
          </label>

          <div className="ai-field">
            <span>动作配置（至少一项）</span>
            <div className="ai-action-list">
              <label className="ai-check">
                <input
                  type="checkbox"
                  checked={draft.actions.some((action) => action.type === "notification")}
                  onChange={(event) => toggleAction("notification", event.target.checked)}
                />
                <span>系统通知</span>
              </label>
              {draft.actions.map((action, index) =>
                action.type === "notification" ? (
                  <select
                    key={`notification-${index}`}
                    aria-label="通知级别"
                    value={action.severity}
                    onChange={(event) =>
                      patch({
                        actions: draft.actions.map((item, current) =>
                          current === index ? { ...action, severity: event.target.value as Severity } : item,
                        ),
                      })
                    }
                  >
                    {SEVERITIES.map((severity) => (
                      <option key={severity.value} value={severity.value}>
                        {severity.label}
                      </option>
                    ))}
                  </select>
                ) : null,
              )}

              <label className="ai-check">
                <input
                  type="checkbox"
                  checked={draft.actions.some((action) => action.type === "snapshot")}
                  onChange={(event) => toggleAction("snapshot", event.target.checked)}
                />
                <span>保存证据截图</span>
              </label>
              {draft.actions.map((action, index) =>
                action.type === "snapshot" ? (
                  <label key={`snapshot-${index}`} className="ai-inline-number">
                    <span>保留</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      aria-label="截图保留天数"
                      value={action.retainDays}
                      onChange={(event) =>
                        patch({
                          actions: draft.actions.map((item, current) =>
                            current === index ? { ...action, retainDays: Number(event.target.value) } : item,
                          ),
                        })
                      }
                    />
                    <span>天</span>
                  </label>
                ) : null,
              )}

              <label className="ai-check">
                <input
                  type="checkbox"
                  checked={draft.actions.some((action) => action.type === "voice")}
                  onChange={(event) => toggleAction("voice", event.target.checked)}
                />
                <span>语音提醒</span>
              </label>
              {draft.actions.map((action, index) =>
                action.type === "voice" ? (
                  <input
                    key={`voice-${index}`}
                    aria-label="语音提醒内容"
                    value={action.text}
                    onChange={(event) =>
                      patch({
                        actions: draft.actions.map((item, current) =>
                          current === index ? { ...action, text: event.target.value } : item,
                        ),
                      })
                    }
                  />
                ) : null,
              )}
            </div>
          </div>

          <div className="ai-row ai-row-between">
            <IconButton
              icon={FlaskConical}
              label="试运行最近 24 小时"
              description="用最近事件验证命中数与预计告警，不改动场景"
              onClick={runDry}
            />
            {draft.enabled && (
              <IconButton
                icon={Pause}
                label="暂停此场景"
                description="暂停后不再采集和触发该场景，可随时重新启用"
                onClick={() => {
                  const next = { ...draft, enabled: false, updatedAt: Date.now() };
                  onSave(next);
                  setDraft(next);
                  setSaved(false);
                  setDry(null);
                }}
              />
            )}
            <IconButton
              icon={Save}
              label="保存并启用"
              description="校验通过后保存并立即启用该场景"
              tone="primary"
              disabled={!validation?.ok}
              onClick={save}
            />
          </div>

          {dry && (
            <div className="ai-dry">
              <strong>试运行结果（v{dry.sceneVersion}，与保存前规则同一版本）</strong>
              <span>
                事件 {dry.totalEvents} 条 · 命中 {dry.matched} 条 · 预计告警 {dry.estimatedAlerts} 次
              </span>
              {dry.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}

          <div className="ai-version-history">
            <div className="ai-row">
              <History size={14} aria-hidden="true" />
              <strong>版本历史（当前 v{draft.version}）</strong>
              <span className="ai-muted">每次保存都会保留快照，可回滚到旧版本</span>
            </div>
            {versions.length > 0 ? (
              <ul className="ai-version-list" aria-label="场景版本历史">
                {versions
                  .slice()
                  .reverse()
                  .map((item) => (
                    <li key={`${item.sceneId}-v${item.version}`}>
                      <span>
                        v{item.version} · {new Date(item.savedAt).toLocaleString("zh-CN", { hour12: false })} · {item.name}
                      </span>
                      <IconButton
                        icon={Undo2}
                        label={`回滚到 v${item.version}`}
                        description={`恢复 v${item.version} 的规则并生成新版本`}
                        size="xs"
                        tone="ghost"
                        onClick={() => rollbackTo(item.version)}
                      />
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="ai-muted">保存一次后即可在这里看到历史版本。</p>
            )}
          </div>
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
