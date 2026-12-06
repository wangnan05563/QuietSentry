import { guardAssistantOutput } from "./injectionGuard";
import { routeIntent } from "./intentRouter";
import type { RouteDecision, ToolName } from "./intentRouter";

export interface ToolResult {
  summary: string;
  refs?: string[];
}

export interface ToolExecutor {
  execute(name: ToolName, args: Record<string, unknown>): Promise<ToolResult>;
}

export interface PendingConfirm {
  tool: ToolName;
  args: Record<string, unknown>;
  description: string;
}

export interface AssistantReply {
  text: string;
  refs: string[];
  pendingConfirm?: PendingConfirm;
  refusal?: string;
}

export interface ConversationOptions {
  maxToolsPerTurn?: number;
  chunkSize?: number;
}

const WRITE_LABELS: Partial<Record<ToolName, string>> = {
  draft_scene: "创建场景草稿",
  draft_scene_update: "修改场景草稿",
  submit_feedback: "提交误报反馈",
};

function describePending(decision: RouteDecision, text: string): PendingConfirm {
  const tool = decision.tool ?? "draft_scene";
  const label = WRITE_LABELS[tool] ?? "执行操作";
  return { tool, args: { ...decision.args, text }, description: `${label}：${text.slice(0, 60)}` };
}

function chunk(text: string, size: number): string[] {
  const chars = Array.from(text);
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += size) chunks.push(chars.slice(i, i + size).join(""));
  return chunks;
}

/**
 * 对话编排：路由 → 拒绝/写确认/只读工具 → 结构化回答 + 引用。
 * 写操作只产出待确认卡片，绝不直接执行（PRD §8.3）。
 */
export class ConversationOrchestrator {
  private readonly maxTools: number;
  private readonly chunkSize: number;

  constructor(private readonly tools: ToolExecutor, options: ConversationOptions = {}) {
    this.maxTools = options.maxToolsPerTurn ?? 2;
    this.chunkSize = options.chunkSize ?? 8;
  }

  async send(text: string, onChunk?: (piece: string) => void): Promise<AssistantReply> {
    const emit = (reply: AssistantReply): AssistantReply => {
      if (onChunk) for (const piece of chunk(reply.text, this.chunkSize)) onChunk(piece);
      return reply;
    };
    const decision = routeIntent(text);

    if (decision.kind !== "tool") {
      return emit({ text: decision.refusal?.message ?? "我暂时无法处理这个请求。", refs: [], refusal: decision.refusal?.code });
    }
    if (decision.write) {
      const pending = describePending(decision, text);
      return emit({
        text: `我准备好了${pending.description.split("：")[0]}，确认后才会生效。请检查草稿再决定。`,
        refs: [],
        pendingConfirm: pending,
      });
    }

    const calls: Array<{ name: ToolName; args: Record<string, unknown> }> = [
      { name: decision.tool!, args: decision.args },
    ];
    // 追问原因时补充场景上下文（最多 2 个工具）。
    if (decision.tool === "get_event_detail" && this.maxTools > 1) {
      calls.push({ name: "get_scene", args: {} });
    }

    const summaries: string[] = [];
    const refs: string[] = [];
    for (const call of calls.slice(0, this.maxTools)) {
      try {
        const result = await this.tools.execute(call.name, call.args);
        if (result.summary) summaries.push(result.summary);
        refs.push(...(result.refs ?? []));
      } catch {
        summaries.push("这项信息暂时查不到，请稍后再试。");
      }
    }

    const textOut = summaries.length ? summaries.slice(0, 3).join(" ") : "目前没有查到相关记录。";
    const guard = guardAssistantOutput(textOut);
    if (!guard.ok) {
      return emit({ text: "这个结论不适合直接展示，请查看原始事件。", refs });
    }
    return emit({ text: textOut, refs: [...new Set(refs)] });
  }
}

/** 仅用于 UI：把待确认操作转成可读文案。 */
export function describeConfirm(pending: PendingConfirm): string {
  return pending.description;
}
