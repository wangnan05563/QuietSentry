import { describe, expect, it } from "vitest";
import { AiStateMachine, BACKOFF_BASE_MS, HEALTH_TIMEOUT_MS } from "./stateMachine";

function clock(start = 1_000) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

describe("AI 状态机", () => {
  it("开启进入 connecting，健康通过后 ready", () => {
    const c = clock();
    const sm = new AiStateMachine(c.now);
    expect(sm.phase).toBe("off");
    expect(sm.enable()).toBe(true);
    expect(sm.phase).toBe("connecting");
    expect(sm.statusText()).toBe("正在连接本地模型…");
    expect(sm.canReadFrames()).toBe(false);
    expect(sm.healthOk()).toBe(true);
    expect(sm.phase).toBe("ready");
    expect(sm.statusText()).toBe("AI 值守中 · 本地 · 画面不出局域网");
    expect(sm.canReadFrames()).toBe(true);
  });

  it("健康检查超时 10 秒转 degraded 并进入退避", () => {
    const c = clock();
    const sm = new AiStateMachine(c.now);
    sm.enable();
    c.advance(HEALTH_TIMEOUT_MS - 1);
    expect(sm.checkHealthTimeout()).toBe(false);
    c.advance(1);
    expect(sm.checkHealthTimeout()).toBe(true);
    expect(sm.phase).toBe("degraded");
    expect(sm.state.lastError).toBe("health_timeout");
    expect(sm.state.nextRetryAt).toBe(c.now() + BACKOFF_BASE_MS);
  });

  it("退避指数增长并封顶 60 秒", () => {
    const sm = new AiStateMachine(() => 0);
    expect(sm.backoffFor(1)).toBe(2_000);
    expect(sm.backoffFor(2)).toBe(4_000);
    expect(sm.backoffFor(3)).toBe(8_000);
    expect(sm.backoffFor(10)).toBe(60_000);
  });

  it("到点重试 connecting，恢复后清零失败次数", () => {
    const c = clock();
    const sm = new AiStateMachine(c.now);
    sm.enable();
    c.advance(10_000);
    sm.checkHealthTimeout();
    expect(sm.state.attempts).toBe(1);
    expect(sm.retryIfDue()).toBe(false);
    c.advance(BACKOFF_BASE_MS);
    expect(sm.retryIfDue()).toBe(true);
    expect(sm.phase).toBe("connecting");
    sm.healthOk();
    expect(sm.state.attempts).toBe(0);
    expect(sm.state.nextRetryAt).toBeNull();
  });

  it("分析开始/结束在 ready 与 analyzing 间切换，并给出场景文案", () => {
    const sm = new AiStateMachine(() => 0);
    sm.enable();
    sm.healthOk();
    expect(sm.beginAnalysis()).toBe(true);
    expect(sm.phase).toBe("analyzing");
    expect(sm.statusText("宝宝看护")).toBe("正在理解：宝宝看护");
    expect(sm.beginAnalysis()).toBe(false);
    expect(sm.endAnalysis()).toBe(true);
    expect(sm.phase).toBe("ready");
  });

  it("分析失败降级，关闭清空重试", () => {
    const sm = new AiStateMachine(() => 0);
    sm.enable();
    sm.healthOk();
    sm.beginAnalysis();
    expect(sm.analysisFail("model_crash")).toBe(true);
    expect(sm.phase).toBe("degraded");
    expect(sm.state.lastError).toBe("model_crash");
    expect(sm.disable()).toBe(true);
    expect(sm.phase).toBe("off");
    expect(sm.state.attempts).toBe(0);
    expect(sm.state.nextRetryAt).toBeNull();
    expect(sm.statusText()).toBe("AI 值守已关闭；监控与录像正常");
  });

  it("隐私暂停停止读帧，恢复必须重新连接", () => {
    const sm = new AiStateMachine(() => 0);
    sm.enable();
    sm.healthOk();
    expect(sm.pause()).toBe(true);
    expect(sm.phase).toBe("paused");
    expect(sm.canReadFrames()).toBe(false);
    expect(sm.statusText()).toBe("隐私暂停：AI 不读取画面");
    expect(sm.enable()).toBe(false);
    expect(sm.resume()).toBe(true);
    expect(sm.phase).toBe("connecting");
    expect(sm.healthOk()).toBe(true);
    expect(sm.phase).toBe("ready");
  });

  it("订阅者收到每次状态变化", () => {
    const sm = new AiStateMachine(() => 0);
    const seen: string[] = [];
    const off = sm.subscribe((s) => seen.push(s.phase));
    sm.enable();
    sm.healthOk();
    off();
    sm.pause();
    expect(seen).toEqual(["connecting", "ready"]);
  });
});
