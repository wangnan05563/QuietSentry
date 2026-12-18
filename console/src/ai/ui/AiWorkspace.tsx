import { useEffect, useMemo, useState } from "react";
import type { AiEvent, AiFeedback, FeedbackType, Observation, SceneRule } from "../types";
import type { AiStateMachine } from "../stateMachine";
import { ConversationOrchestrator } from "../conversation";
import type { AssistantReply, PendingConfirm } from "../conversation";
import type { FeedbackReason } from "../feedback";
import { feedbackStats } from "../feedback";
import { AiStatusPanel } from "./AiStatusPanel";
import { ChatPanel } from "./ChatPanel";
import { FeedbackBar } from "./FeedbackBar";
import { OverlayLayer } from "./OverlayLayer";
import type { OverlayBox } from "./OverlayLayer";
import { SceneEditor } from "./SceneEditor";
import "./ai.css";

export interface AiWorkspaceProps {
  machine: AiStateMachine;
  scenes: SceneRule[];
  devices: Array<{ id: string; name: string }>;
  events?: AiEvent[];
  observations?: Observation[];
  /** 状态卡上的模型标签；缺省按场景策略说明。 */
  modelLabel?: string;
  /** 流水线排队数（真实队列）；缺省用观察状态统计。 */
  queued?: number;
  feedback?: AiFeedback[];
  onSaveScene?: (scene: SceneRule) => void;
  onFeedback?: (observationId: string, sceneId: string, type: FeedbackType, reason?: FeedbackReason) => void;
  onUndoFeedback?: (observationId: string) => void;
  onSend?: (text: string, onChunk: (piece: string) => void) => Promise<AssistantReply>;
  onConfirm?: (pending: PendingConfirm) => void;
  onOpenRef?: (ref: string) => void;
}

function zoneBoxes(scene: SceneRule | undefined): OverlayBox[] {
  if (!scene) return [];
  return scene.gate.zoneGrid.map((cell) => ({
    id: `zone-${cell}`,
    x: (cell % 4) / 4,
    y: Math.floor(cell / 4) / 3,
    w: 1 / 4,
    h: 1 / 3,
    label: scene.gate.zones[0] ?? "关注区域",
    severity: "watch",
  }));
}

function demoOrchestrator(): ConversationOrchestrator {
  return new ConversationOrchestrator({
    async execute(name) {
      if (name === "get_live_snapshot") return { summary: "现在画面里没有人，宝宝在婴儿床内。", refs: ["snapshot:live"] };
      if (name === "query_events") return { summary: "昨天有 3 条事件，其中 1 条宝宝醒来。", refs: ["event:3"] };
      if (name === "get_scene") return { summary: "当前有 2 个场景：宝宝看护、宠物提醒。", refs: ["scene:1", "scene:2"] };
      return { summary: "已查到相关记录。", refs: [] };
    },
  });
}

const demo = demoOrchestrator();

/** AI 值守工作区：状态、场景编辑、对话、反馈与叠层的组合视图。 */
export function AiWorkspace(props: AiWorkspaceProps) {
  const { machine } = props;
  const [state, setState] = useState(machine.state);
  const [sceneList, setSceneList] = useState(props.scenes);
  const [selectedSceneId, setSelectedSceneId] = useState<string | undefined>(undefined);

  useEffect(() => machine.subscribe(setState), [machine]);
  useEffect(() => setSceneList(props.scenes), [props.scenes]);

  const activeScene = useMemo(
    () => sceneList.find((scene) => scene.sceneId === selectedSceneId) ?? sceneList.find((scene) => scene.enabled) ?? sceneList[0],
    [sceneList, selectedSceneId],
  );
  const latest = props.observations?.[0];
  const queued =
    props.queued ?? props.observations?.filter((item) => item.state === "queued").length ?? 0;
  const sceneStats = latest ? feedbackStats(props.feedback ?? [], latest.sceneId) : undefined;
  const send = props.onSend ?? ((text, onChunk) => demo.send(text, onChunk));

  const saveScene = (scene: SceneRule) => {
    setSceneList((list) => {
      const exists = list.some((item) => item.sceneId === scene.sceneId);
      return exists ? list.map((item) => (item.sceneId === scene.sceneId ? scene : item)) : [...list, scene];
    });
    props.onSaveScene?.(scene);
  };

  return (
    <div className="ai-workspace">
      <AiStatusPanel
        phase={state.phase}
        statusText={machine.statusText(activeScene?.name)}
        modelLabel={props.modelLabel ?? "本地 VLM（按场景策略）"}
        queued={queued}
        onEnable={() => machine.enable()}
        onDisable={() => machine.disable()}
        onPause={() => machine.pause()}
        onResume={() => machine.resume()}
        onRetry={() => {
          if (machine.phase === "degraded") machine.retryIfDue() || machine.enable();
        }}
      />

      <div className="ai-layout">
        <div className="ai-col">
          <SceneEditor
            devices={props.devices}
            scene={activeScene}
            scenes={sceneList}
            events={props.events}
            onSelectScene={setSelectedSceneId}
            onSave={(scene) => {
              setSelectedSceneId(scene.sceneId);
              saveScene(scene);
            }}
          />
          <section className="ai-card">
            <header className="ai-card-head">
              <h2>实时叠层</h2>
              <span className="ai-muted">画面不出局域网；叠层只做提示</span>
            </header>
            <div className="ai-stage">
              <OverlayLayer
                boxes={zoneBoxes(activeScene)}
                active={machine.canReadFrames()}
                status={
                  state.phase === "ready" || state.phase === "analyzing"
                    ? "ok"
                    : state.phase === "off" || state.phase === "paused"
                      ? "off"
                      : "warn"
                }
                statusText={
                  machine.canReadFrames() ? "AI 正在理解画面" : machine.statusText(activeScene?.name)
                }
                lastAnalyzedAt={latest?.createdAt}
                sceneName={activeScene?.name}
              />
            </div>
          </section>
        </div>

        <div className="ai-col">
          <ChatPanel onSend={send} onConfirm={props.onConfirm} onOpenRef={props.onOpenRef} />
          <section className="ai-card">
            <header className="ai-card-head">
              <h2>最近判断</h2>
              <span className="ai-muted">不确定结果不会告警</span>
            </header>
            {latest ? (
              <div className="ai-latest">
                <div className="ai-latest-top">
                  <strong>{latest.summary}</strong>
                  <span className={`ai-badge ai-badge-${latest.severity}`}>{latest.severity}</span>
                </div>
                <p className="ai-muted">
                  置信度 {(latest.confidence * 100).toFixed(0)}% · {new Date(latest.createdAt).toLocaleString("zh-CN")}
                  {latest.uncertain ? " · 不确定，不告警" : ""}
                </p>
                <FeedbackBar
                  observationId={latest.id}
                  sceneId={latest.sceneId}
                  stats={sceneStats}
                  onSubmit={(type, reason) => props.onFeedback?.(latest.id, latest.sceneId, type, reason)}
                  onUndo={props.onUndoFeedback ? () => props.onUndoFeedback?.(latest.id) : undefined}
                  readOnly={props.machine.phase === "off" || props.machine.phase === "paused"}
                />
              </div>
            ) : (
              <p className="ai-muted">还没有 AI 判断。开启值守后，命中场景的事件会出现在这里。</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
