import { useEffect, useRef, useState } from "react";
import { Check, Send, Trash2, X } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import type { AssistantReply, PendingConfirm } from "../conversation";

export interface ChatPanelProps {
  onSend: (text: string, onChunk: (piece: string) => void) => Promise<AssistantReply>;
  onConfirm?: (pending: PendingConfirm) => void;
  suggestions?: string[];
  /** 点击证据 chip 时跳转到事件/场景/快照。 */
  onOpenRef?: (ref: string) => void;
}

interface Bubble {
  id: number;
  role: "user" | "assistant";
  text: string;
  refs: string[];
  pending?: PendingConfirm;
  confirmed?: boolean;
  refusal?: string;
  /** 流式生成中：渲染占位、且不写盘，避免每个 token 全量序列化。 */
  streaming?: boolean;
}

const DEFAULT_SUGGESTIONS = ["现在客厅有人吗", "昨天有哪些事件", "创建一个宝宝看护场景", "这次是误报"];
const CHAT_STORAGE_KEY = "qs.ai.chat.v1";
/** 1 条问候 + 20 轮问答；超出只保留最近的部分，避免 localStorage 无限增长。 */
const MAX_STORED_BUBBLES = 41;
/** 对话保留 7 天：本机共用账号时避免看到一周前的旧上下文。 */
const CHAT_TTL_MS = 7 * 24 * 3600 * 1000;
const GREETING_TEXT = "我在。可以问家里的实时情况、昨天的事件，或者让我起草一个场景。";

function greeting(): Bubble {
  return { id: 0, role: "assistant", text: GREETING_TEXT, refs: [] };
}

/** 从本地恢复对话；损坏、过期或不可用时回到初始问候，不影响监控与事件。 */
function loadBubbles(): Bubble[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [greeting()];
    const parsed: unknown = JSON.parse(raw);
    // 兼容旧格式（纯数组）；新格式带写入时间，用于 TTL 判断。
    const payload = Array.isArray(parsed)
      ? { at: 0, bubbles: parsed }
      : (parsed as { at?: unknown; bubbles?: unknown });
    if (!Array.isArray(payload.bubbles)) return [greeting()];
    if (typeof payload.at === "number" && payload.at > 0 && Date.now() - payload.at > CHAT_TTL_MS) {
      localStorage.removeItem(CHAT_STORAGE_KEY);
      return [greeting()];
    }
    const restored = (payload.bubbles as unknown[])
      .filter(
        (item): item is { role: "user" | "assistant"; text: string; refs?: unknown; refusal?: unknown } =>
          Boolean(item) &&
          typeof item === "object" &&
          ((item as { role?: unknown }).role === "user" || (item as { role?: unknown }).role === "assistant") &&
          typeof (item as { text?: unknown }).text === "string" &&
          Boolean((item as { text: string }).text.trim()),
      )
      .map((item, index) => ({
        id: index + 1,
        role: item.role,
        text: item.text,
        refs: Array.isArray(item.refs) ? item.refs.filter((ref): ref is string => typeof ref === "string") : [],
        refusal: typeof item.refusal === "string" ? item.refusal : undefined,
      }));
    return restored.length ? restored : [greeting()];
  } catch {
    return [greeting()];
  }
}

/** AI 对话面板：结论 + 引用 + 写操作待确认卡片；对话记录只存本地，可一键清除。 */
export function ChatPanel({ onSend, onConfirm, suggestions = DEFAULT_SUGGESTIONS, onOpenRef }: ChatPanelProps) {
  const [bubbles, setBubbles] = useState<Bubble[]>(loadBubbles);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const nextId = useRef(Math.max(0, ...bubbles.map((bubble) => bubble.id)) + 1);

  useEffect(() => {
    // 流式生成中不落盘：否则每个 token 都会 JSON.stringify 整个对话列表，明显拖慢主线程。
    if (bubbles.some((bubble) => bubble.streaming)) return;
    try {
      const persisted = bubbles
        .filter((bubble) => bubble.text.trim())
        .slice(-MAX_STORED_BUBBLES)
        .map(({ role, text, refs, refusal }) => ({ role, text, refs, refusal }));
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify({ at: Date.now(), bubbles: persisted }));
    } catch {
      // 存储不可用或已满时保留内存会话，不影响当前对话。
    }
  }, [bubbles]);

  const clear = () => {
    try {
      localStorage.removeItem(CHAT_STORAGE_KEY);
    } catch {
      // 清除失败时仍清空内存会话。
    }
    nextId.current = 1;
    setBubbles([greeting()]);
  };

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setInput("");
    const userId = nextId.current++;
    const assistantId = nextId.current++;
    setBubbles((list) => [
      ...list,
      { id: userId, role: "user", text: content, refs: [] },
      { id: assistantId, role: "assistant", text: "", refs: [], streaming: true },
    ]);
    try {
      const reply = await onSend(content, (piece) => {
        setBubbles((list) =>
          list.map((bubble) => (bubble.id === assistantId ? { ...bubble, text: bubble.text + piece } : bubble)),
        );
      });
      setBubbles((list) =>
        list.map((bubble) =>
          bubble.id === assistantId
            ? {
                ...bubble,
                text: reply.text,
                refs: reply.refs,
                pending: reply.pendingConfirm,
                refusal: reply.refusal,
                streaming: false,
              }
            : bubble,
        ),
      );
    } catch {
      setBubbles((list) =>
        list.map((bubble) =>
          bubble.id === assistantId
            ? {
                ...bubble,
                text: bubble.text
                  ? `${bubble.text}\n\n（输出中断，已保留已生成内容，可重试）`
                  : "抱歉，刚才没连上本地的 AI，稍后再试。",
                streaming: false,
              }
            : bubble,
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const confirm = (bubble: Bubble) => {
    if (!bubble.pending || !onConfirm) return;
    onConfirm(bubble.pending);
    setBubbles((list) => list.map((item) => (item.id === bubble.id ? { ...item, confirmed: true } : item)));
  };

  return (
    <section className="ai-card ai-chat" aria-label="AI 对话">
      <header className="ai-card-head">
        <h2>问一句</h2>
        <div className="ai-chat-head-actions">
          <span className="ai-muted">只查家里的画面与事件，不控制设备</span>
          <IconButton
            icon={Trash2}
            label="清除对话"
            description="清除本地保存的对话记录，不影响事件与场景"
            tone="ghost"
            size="sm"
            onClick={clear}
          />
        </div>
      </header>

      <div className="ai-chat-log" aria-live="polite">
        {bubbles.map((bubble) => (
          <div key={bubble.id} className={`ai-bubble ai-bubble-${bubble.role}`}>
            <div className="ai-bubble-text">{bubble.text || (bubble.streaming ? "…" : "")}</div>
            {bubble.refs.length > 0 && (
              <div className="ai-refs">
                {bubble.refs.map((ref) =>
                  onOpenRef ? (
                    <button
                      key={ref}
                      type="button"
                      className="ai-ref ai-ref-link"
                      onClick={() => onOpenRef(ref)}
                      title="打开证据"
                    >
                      {ref}
                    </button>
                  ) : (
                    <span key={ref} className="ai-ref">
                      {ref}
                    </span>
                  ),
                )}
              </div>
            )}
            {bubble.refusal && (
              <div className="ai-refusal" role="status">
                这个请求超出了只读范围（{bubble.refusal}）：AI 只能查询家里的事件与画面，不能控制设备、绕过权限或读取凭据。
              </div>
            )}
            {bubble.pending && (
              <div className="ai-confirm">
                <p>{bubble.pending.description}</p>
                {bubble.confirmed ? (
                  <span className="ai-ok">已确认，等待执行结果</span>
                ) : (
                  <div className="ai-row">
                    <IconButton
                      icon={Check}
                      label="确认"
                      description="确认执行这次写操作；执行前仍受场景权限约束"
                      tone="primary"
                      size="sm"
                      onClick={() => confirm(bubble)}
                    />
                    <IconButton
                      icon={X}
                      label="取消"
                      description="放弃本次写操作，不改变任何场景"
                      tone="ghost"
                      size="sm"
                      onClick={() =>
                        setBubbles((list) =>
                          list.map((item) => (item.id === bubble.id ? { ...item, pending: undefined } : item)),
                        )
                      }
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="ai-suggestions">
        {suggestions.map((item) => (
          <button key={item} type="button" className="ai-chip" onClick={() => void send(item)} disabled={busy}>
            {item}
          </button>
        ))}
      </div>

      <form
        className="ai-chat-input"
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
      >
        <textarea
          value={input}
          placeholder="例如：宝宝现在在床里吗？（Shift+Enter 换行）"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(input);
            }
          }}
          rows={2}
          aria-label="输入问题"
        />
        <IconButton
          icon={Send}
          label="发送"
          description="把问题发送给本地 AI 值守，仅查询画面与事件"
          tone="primary"
          type="submit"
          busy={busy}
          disabled={!input.trim()}
        />
      </form>
    </section>
  );
}
