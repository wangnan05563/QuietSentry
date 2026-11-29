import { describe, expect, it } from "vitest";
import { evaluatePauseStatus, PAUSE_POLL_TIMEOUT_MS, pollPauseConfirmation, precheckPause } from "./pauseStore";

describe("T06721 Owner 暂停前置校验", () => {
  it("Owner 在线设备允许暂停", async () => {
    const verdict = await precheckPause("Owner", "online");
    expect(verdict.allowed).toBe(true);
    expect(verdict.code).toBe("ok");
  });

  it("非在线状态拒绝", async () => {
    const verdict = await precheckPause("Owner", "paused");
    expect(verdict.allowed).toBe(false);
    expect(verdict.code).toBe("device_not_online");
  });
});

describe("T06723 拒绝非 Owner 暂停", () => {
  it("Member/Guest 即使在线也被拒绝", async () => {
    for (const role of ["Member", "Guest"] as const) {
      const verdict = await precheckPause(role, "online");
      expect(verdict.allowed).toBe(false);
      expect(verdict.code).toBe("owner_required");
    }
  });
});

describe("T06722 轮询确认暂停", () => {
  it("只有 paused=true 才确认成功", () => {
    expect(evaluatePauseStatus('{"running":true,"paused":false}', 500).observation).toBe("pending");
    expect(evaluatePauseStatus('{"running":true,"paused":true}', 500).observation).toBe("confirmed");
    expect(evaluatePauseStatus('{"running":true,"paused":false}', PAUSE_POLL_TIMEOUT_MS).code).toBe("pause_timeout");
  });

  it("未采集/非法响应不伪造成功", () => {
    expect(evaluatePauseStatus('{"running":false}', 500).code).toBe("not_running");
    expect(evaluatePauseStatus("oops", 500).code).toBe("invalid_status");
  });

  it("轮询按 500ms 间隔直到确认", async () => {
    const replies = ['{"running":true,"paused":false}', '{"running":true,"paused":false}', '{"running":true,"paused":true}'];
    let index = 0;
    let now = 0;
    const sleeps: number[] = [];
    const step = await pollPauseConfirmation(
      async () => replies[index++],
      async (ms) => { sleeps.push(ms); now += ms; },
      () => now,
    );
    expect(step.observation).toBe("confirmed");
    expect(sleeps).toEqual([500, 500]);
    expect(index).toBe(3);
  });
});
