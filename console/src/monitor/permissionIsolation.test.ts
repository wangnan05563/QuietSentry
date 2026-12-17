import { describe, expect, it } from "vitest";
import {
  ACTION_MATRIX,
  LOCAL_ONLY_ACTIONS,
  REMOTE_ALLOWED_ACTIONS,
  authorizeAction,
  createAuditTrail,
  summarizeAudit,
  verifyRemoteAuditCompleteness,
  type MonitorAction,
} from "./permissionIsolation";

describe("权限隔离与审计（NFR-PCM-S9）", () => {
  it("权限矩阵：远程只允许 观看/数字变焦/暂停，六项高危动作仅本机可操作", () => {
    expect([...REMOTE_ALLOWED_ACTIONS].sort()).toEqual(["digital_zoom", "pause", "view"]);
    expect([...LOCAL_ONLY_ACTIONS].sort()).toEqual([
      "clear_mask",
      "refresh_pair_code",
      "resume_capture",
      "revoke_authorization",
      "start_node",
      "stop_node",
    ]);
    expect(ACTION_MATRIX).toHaveLength(9);

    for (const action of REMOTE_ALLOWED_ACTIONS) {
      expect(authorizeAction("remote", action)).toEqual({ allowed: true });
      expect(authorizeAction("local", action)).toEqual({ allowed: true });
    }
    for (const action of LOCAL_ONLY_ACTIONS) {
      expect(authorizeAction("remote", action)).toEqual({ allowed: false, reason: "remote_forbidden" });
      expect(authorizeAction("local", action)).toEqual({ allowed: true });
    }
  });

  it("远程操作全程审计：放行与被拒的远程请求都落审计记录，序号单调递增", () => {
    let clock = 1_760_000_000_000;
    const trail = createAuditTrail({ now: () => (clock += 1000) });
    const zoom = trail.perform({ actor: "remote", action: "digital_zoom", detail: "viewer-1" });
    expect(zoom.decision.allowed).toBe(true);
    expect(zoom.entry).toMatchObject({ seq: 1, actor: "remote", action: "digital_zoom", result: "allowed", detail: "viewer-1" });

    const illegal = trail.perform({ actor: "remote", action: "resume_capture" });
    expect(illegal.decision).toEqual({ allowed: false, reason: "remote_forbidden" });
    expect(illegal.entry).toMatchObject({ seq: 2, actor: "remote", action: "resume_capture", result: "denied" });

    const local = trail.perform({ actor: "local", action: "revoke_authorization" });
    expect(local.decision.allowed).toBe(true);
    expect(local.entry).toMatchObject({ seq: 3, actor: "local", action: "revoke_authorization", result: "allowed" });

    expect(trail.size()).toBe(3);
    expect(trail.entries().map((record) => record.seq)).toEqual([1, 2, 3]);
    expect(trail.entries()[0].at).toBe(new Date(1_760_000_001_000).toISOString());
  });

  it("远程尝试与审计覆盖率：混合 10 次远程请求（3 放行 + 7 被拒）全部有据可查", () => {
    const trail = createAuditTrail({ now: () => 1_760_000_000_000 });
    const remoteActions: MonitorAction[] = [
      "view",
      "digital_zoom",
      "pause",
      "resume_capture",
      "clear_mask",
      "start_node",
      "stop_node",
      "refresh_pair_code",
      "revoke_authorization",
      "resume_capture",
    ];
    for (const action of remoteActions) trail.perform({ actor: "remote", action });
    trail.perform({ actor: "local", action: "start_node" });

    const completeness = verifyRemoteAuditCompleteness(trail.entries());
    expect(completeness).toEqual({ remoteAttempts: 10, remoteAudited: 10, missing: 0, complete: true });

    const summary = summarizeAudit(trail.entries());
    expect(summary).toMatchObject({
      total: 11,
      allowed: 4,
      denied: 7,
      remoteAllowed: 3,
      remoteDenied: 7,
      localAllowed: 1,
      localDenied: 0,
    });
  });

  it("verifyRemoteAuditCompleteness 对缺失审计的记录判不完整", () => {
    const trail = createAuditTrail();
    trail.perform({ actor: "remote", action: "view" });
    trail.perform({ actor: "remote", action: "resume_capture" });
    const tampered = trail.entries().map((record, index) => (index === 1 ? { ...record, result: "" as unknown as "denied" } : record));
    const verdict = verifyRemoteAuditCompleteness(tampered);
    expect(verdict.missing).toBe(1);
    expect(verdict.complete).toBe(false);
  });
});