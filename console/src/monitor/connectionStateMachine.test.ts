import { describe, expect, it } from "vitest";
import { createConnectionStateMachine, heartbeatAgeLevel } from "./connectionStateMachine";

describe("重连与离线状态机（NFR-PCM-02 / §5.3 / §5.4）", () => {
  it("unknown → connecting → online，连续 2 次失败进入 reconnecting 并退避", () => {
    const sm = createConnectionStateMachine();
    expect(sm.getSnapshot().phase).toBe("unknown");
    sm.beginProbe(1000);
    expect(sm.getSnapshot().phase).toBe("connecting");
    sm.observe({ outcome: "ok", now: 1100, rttMs: 40 });
    expect(sm.getSnapshot().phase).toBe("online");

    sm.observe({ outcome: "timeout", now: 3100 });
    expect(sm.getSnapshot().phase).toBe("online");
    sm.observe({ outcome: "timeout", now: 5100 });
    const reconnect = sm.getSnapshot();
    expect(reconnect.phase).toBe("reconnecting");
    expect(reconnect.reconnectAttempt).toBe(1);
    expect(reconnect.nextRetryAt).toBe(5100 + 500);
  });

  it("连续 5 次失败或距上次成功 ≥15s 进入 offline，恢复后回到 online 并清零重试", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000, rttMs: 20 });
    for (let i = 1; i <= 4; i += 1) sm.observe({ outcome: "timeout", now: 1000 + i * 2000 });
    expect(sm.getSnapshot().phase).toBe("reconnecting");
    sm.observe({ outcome: "error", now: 10000 });
    expect(sm.getSnapshot().phase).toBe("offline");
    expect(sm.getSnapshot().consecutiveMisses).toBe(5);

    sm.observe({ outcome: "ok", now: 12000, rttMs: 25, deviceChangedAt: 11000 });
    const recovered = sm.getSnapshot();
    expect(recovered.phase).toBe("online");
    expect(recovered.consecutiveMisses).toBe(0);
    expect(recovered.reconnectAttempt).toBe(0);
    expect(recovered.visibleLatencyMs).toBe(1000);
    expect(recovered.visibleLatencyMs!).toBeLessThanOrEqual(2000);
  });

  it("距上次成功满 15s 即使未满 5 次失败也判离线", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000 });
    sm.observe({ outcome: "timeout", now: 9000 });
    sm.observe({ outcome: "timeout", now: 16000 });
    expect(sm.getSnapshot().phase).toBe("offline");
  });

  it("401 进入 auth_expired 终态，TLS 失败进入 insecure 终态，403 不影响连接", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000 });
    sm.observe({ outcome: "forbidden", now: 3000 });
    expect(sm.getSnapshot().phase).toBe("online");
    expect(sm.getSnapshot().consecutiveMisses).toBe(0);

    sm.observe({ outcome: "auth_expired", now: 5000 });
    expect(sm.getSnapshot().phase).toBe("auth_expired");
    sm.observe({ outcome: "ok", now: 7000 });
    expect(sm.getSnapshot().phase).toBe("auth_expired");

    const tlsSm = createConnectionStateMachine();
    tlsSm.observe({ outcome: "ok", now: 1000 });
    tlsSm.observe({ outcome: "tls", now: 2000 });
    expect(tlsSm.getSnapshot().phase).toBe("insecure");
  });

  it("设备端 paused / masked 覆盖 online 显示且不改变成功状态", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000, status: { paused: true } });
    expect(sm.getSnapshot().phase).toBe("paused");
    sm.observe({ outcome: "ok", now: 3000, status: { masked: true, paused: true } });
    expect(sm.getSnapshot().phase).toBe("masked");
    sm.observe({ outcome: "ok", now: 5000, status: {} });
    expect(sm.getSnapshot().phase).toBe("online");
  });

  it("重连 10 次后转 30s 低频，而不是放弃", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000 });
    let now = 1000;
    for (let i = 1; i <= 12; i += 1) {
      now += 2000;
      sm.observe({ outcome: "timeout", now });
    }
    const snap = sm.getSnapshot();
    expect(snap.phase).toBe("offline");
    expect(snap.reconnectAttempt).toBe(11);
    expect(snap.nextRetryAt! - now).toBe(30000);
  });

  it("连续 3 次 RTT 超过 150ms 标记链路抖动，恢复后清除", () => {
    const sm = createConnectionStateMachine();
    sm.observe({ outcome: "ok", now: 1000, rttMs: 200 });
    sm.observe({ outcome: "ok", now: 3000, rttMs: 180 });
    expect(sm.getSnapshot().linkJitter).toBe(false);
    sm.observe({ outcome: "ok", now: 5000, rttMs: 160 });
    expect(sm.getSnapshot().linkJitter).toBe(true);
    sm.observe({ outcome: "ok", now: 7000, rttMs: 20 });
    expect(sm.getSnapshot().linkJitter).toBe(false);
  });

  it("心跳年龄分级：60s 提醒、180s 错误", () => {
    expect(heartbeatAgeLevel(59_999)).toBe("ok");
    expect(heartbeatAgeLevel(60_000)).toBe("warn");
    expect(heartbeatAgeLevel(180_000)).toBe("error");
  });
});