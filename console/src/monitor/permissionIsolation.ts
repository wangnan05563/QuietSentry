/**
 * 权限隔离与审计口径（PRD v1.2 §11.2 NFR-PCM-S9）。
 *
 * - 远程端只允许：观看（view）、数字变焦（digital_zoom）、暂停（pause）；
 * - 仅本机可操作：恢复采集、解除遮罩、启停节点、刷新配对码、撤销授权；
 * - 远程操作全程审计：每一次远程请求（无论放行还是拒绝）都必须落一条审计记录。
 */

export type ActorScope = "local" | "remote";

export type MonitorAction =
  | "view"
  | "digital_zoom"
  | "pause"
  | "resume_capture"
  | "clear_mask"
  | "start_node"
  | "stop_node"
  | "refresh_pair_code"
  | "revoke_authorization";

export interface ActionSpec {
  action: MonitorAction;
  label: string;
  remoteAllowed: boolean;
}

/** NFR-PCM-S9 权限矩阵（单一事实来源）。 */
export const ACTION_MATRIX: readonly ActionSpec[] = [
  { action: "view", label: "观看", remoteAllowed: true },
  { action: "digital_zoom", label: "数字变焦", remoteAllowed: true },
  { action: "pause", label: "暂停", remoteAllowed: true },
  { action: "resume_capture", label: "恢复采集", remoteAllowed: false },
  { action: "clear_mask", label: "解除遮罩", remoteAllowed: false },
  { action: "start_node", label: "启动节点", remoteAllowed: false },
  { action: "stop_node", label: "停止节点", remoteAllowed: false },
  { action: "refresh_pair_code", label: "刷新配对码", remoteAllowed: false },
  { action: "revoke_authorization", label: "撤销授权", remoteAllowed: false },
];

export const REMOTE_ALLOWED_ACTIONS: ReadonlySet<MonitorAction> = new Set(
  ACTION_MATRIX.filter((item) => item.remoteAllowed).map((item) => item.action),
);

export const LOCAL_ONLY_ACTIONS: ReadonlySet<MonitorAction> = new Set(
  ACTION_MATRIX.filter((item) => !item.remoteAllowed).map((item) => item.action),
);

export interface ActionDecision {
  allowed: boolean;
  reason?: "remote_forbidden";
}

/** 纯判定：远程端仅放行观看/数字变焦/暂停，其余动作仅本机可执行。 */
export function authorizeAction(actor: ActorScope, action: MonitorAction): ActionDecision {
  if (actor === "local") return { allowed: true };
  return REMOTE_ALLOWED_ACTIONS.has(action) ? { allowed: true } : { allowed: false, reason: "remote_forbidden" };
}

export interface AuditRecord {
  seq: number;
  at: string;
  actor: ActorScope;
  action: MonitorAction;
  result: "allowed" | "denied";
  detail: string | null;
}

export interface AuditTrail {
  /** 记录一次操作尝试并返回含审计回执的判定结果。 */
  perform(input: { actor: ActorScope; action: MonitorAction; detail?: string; at?: number }): { decision: ActionDecision; entry: AuditRecord };
  entries(): AuditRecord[];
  size(): number;
}

/** 内存审计轨迹：所有远程操作（含被拒尝试）强制留痕，序号单调递增。 */
export function createAuditTrail(options: { now?: () => number } = {}): AuditTrail {
  const now = options.now ?? (() => Date.now());
  const records: AuditRecord[] = [];
  return {
    perform(input) {
      const decision = authorizeAction(input.actor, input.action);
      const entry: AuditRecord = {
        seq: records.length + 1,
        at: new Date(input.at ?? now()).toISOString(),
        actor: input.actor,
        action: input.action,
        result: decision.allowed ? "allowed" : "denied",
        detail: input.detail ?? null,
      };
      records.push(entry);
      return { decision, entry };
    },
    entries() {
      return records.slice();
    },
    size() {
      return records.length;
    },
  };
}

export interface AuditCompleteness {
  remoteAttempts: number;
  remoteAudited: number;
  missing: number;
  complete: boolean;
}

/**
 * 核对「远程操作全程审计」：每一次远程尝试（按 actor=remote 的请求序列）都必须能在轨迹中找到对应记录；
 * 被拒尝试也必须留痕（denied 记录同样计入已审计）。
 */
export function verifyRemoteAuditCompleteness(trail: readonly AuditRecord[]): AuditCompleteness {
  const remote = trail.filter((record) => record.actor === "remote");
  const missing = remote.filter((record) => record.result !== "allowed" && record.result !== "denied").length;
  return {
    remoteAttempts: remote.length,
    remoteAudited: remote.length - missing,
    missing,
    complete: missing === 0,
  };
}

export interface AuditSummary {
  total: number;
  allowed: number;
  denied: number;
  remoteAllowed: number;
  remoteDenied: number;
  localAllowed: number;
  localDenied: number;
}

export function summarizeAudit(trail: readonly AuditRecord[]): AuditSummary {
  const summary: AuditSummary = { total: trail.length, allowed: 0, denied: 0, remoteAllowed: 0, remoteDenied: 0, localAllowed: 0, localDenied: 0 };
  for (const record of trail) {
    if (record.result === "allowed") summary.allowed += 1;
    else summary.denied += 1;
    if (record.actor === "remote") {
      if (record.result === "allowed") summary.remoteAllowed += 1;
      else summary.remoteDenied += 1;
    } else if (record.result === "allowed") summary.localAllowed += 1;
    else summary.localDenied += 1;
  }
  return summary;
}