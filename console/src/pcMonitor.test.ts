import { describe, expect, it } from "vitest";
import {
  backoffDelay,
  buildDiagnosticBundle,
  ConnectionLogStore,
  ConnectionProbeTracker,
  LocalAlertNotifier,
  describeCondition,
  median,
  planProbeQueue,
  scanSensitive,
  summarizeFleet,
  summarizeMissedEvents,
  type ConnectionLog,
} from "./pcMonitor";
import type { SecurityEvent } from "./types";

const logs: ConnectionLog[] = [];
const sink = (entry: ConnectionLog) => logs.push(entry);

describe("PC 端连接监控状态机与阈值", () => {
  it("退避序列 500/1000/2000/4000/8000 封顶", () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(backoffDelay)).toEqual([500, 1000, 2000, 4000, 8000, 8000, 8000]);
  });

  it("首次失败保持在线，连续 2 次进入重连，连续 5 次离线，满 10 次转 30 秒低频", () => {
    const t = new ConnectionProbeTracker("d1", 0);
    t.record({ now: 0, ok: true, rttMs: 40, bitrateKbps: 1200 }, sink);
    expect(t.status.state).toBe("online");
    t.record({ now: 2000, ok: false, errorCode: "E_TIMEOUT" }, sink);
    expect(t.status.state).toBe("online");
    t.record({ now: 4000, ok: false, errorCode: "E_TIMEOUT" }, sink);
    expect(t.status.state).toBe("reconnecting");
    expect(t.status.retryDelayMs).toBe(1000);
    t.record({ now: 6000, ok: false }, sink);
    t.record({ now: 8000, ok: false }, sink);
    expect(t.status.state).toBe("reconnecting");
    t.record({ now: 10000, ok: false }, sink);
    expect(t.status.state).toBe("offline");
    expect(t.status.retryDelayMs).toBe(8000);
    for (let i = 0; i < 5; i += 1) t.record({ now: 12000 + i * 2000, ok: false }, sink);
    expect(t.status.lowFrequency).toBe(true);
    expect(t.status.retryDelayMs).toBe(30000);
    expect(t.status.nextRetryAt).toBe(20000 + 30000);
    expect(logs.some((l) => l.code === "E_LOW_FREQ")).toBe(true);
  });

  it("离线时间超过 15 秒即使 miss 少也判离线；paused/masked 不判离线", () => {
    const t = new ConnectionProbeTracker("d2", 0);
    t.record({ now: 0, ok: true, rttMs: 30 }, sink);
    t.record({ now: 1000, ok: false }, sink);
    t.record({ now: 16000, ok: false }, sink);
    expect(t.status.state).toBe("offline");
    const p = new ConnectionProbeTracker("d3", 0);
    p.record({ now: 0, ok: true, paused: true }, sink);
    expect(p.status.state).toBe("paused");
    p.record({ now: 2000, ok: true, masked: true }, sink);
    expect(p.status.state).toBe("masked");
  });

  it("连续 3 次 RTT >150ms 标抖动但不改变在线主状态；码率低于中位数 50% 持续 10 秒也判抖动", () => {
    const t = new ConnectionProbeTracker("d4", 0);
    for (let i = 0; i < 3; i += 1) t.record({ now: i * 2000, ok: true, rttMs: 30, bitrateKbps: 1000 }, sink);
    t.record({ now: 6000, ok: true, rttMs: 180, bitrateKbps: 1000 }, sink);
    t.record({ now: 8000, ok: true, rttMs: 190, bitrateKbps: 1000 }, sink);
    expect(t.status.quality).toBe("good");
    t.record({ now: 10000, ok: true, rttMs: 200, bitrateKbps: 1000 }, sink);
    expect(t.status.state).toBe("online");
    expect(t.status.quality).toBe("jitter");
    expect(logs.some((l) => l.code === "E_LINK_JITTER")).toBe(true);

    const b = new ConnectionProbeTracker("d5", 0);
    for (let i = 0; i < 6; i += 1) b.record({ now: i * 2000, ok: true, rttMs: 20, bitrateKbps: 2000 }, sink);
    b.record({ now: 12000, ok: true, rttMs: 20, bitrateKbps: 500 }, sink);
    b.record({ now: 16000, ok: true, rttMs: 20, bitrateKbps: 400 }, sink);
    b.record({ now: 22000, ok: true, rttMs: 20, bitrateKbps: 400 }, sink);
    expect(b.status.quality).toBe("jitter");
  });

  it("恢复清零 attempts 并记录离线时长与恢复日志；401 立即授权过期且不自动重试；指纹不一致进入不安全", () => {
    const t = new ConnectionProbeTracker("d6", 0);
    t.record({ now: 0, ok: true, rttMs: 30 }, sink);
    for (let i = 0; i < 5; i += 1) t.record({ now: 2000 * (i + 1), ok: false }, sink);
    expect(t.status.state).toBe("offline");
    t.record({ now: 20000, ok: true, rttMs: 25 }, sink);
    expect(t.status.state).toBe("online");
    expect(t.status.attempts).toBe(0);
    expect(t.status.lastOfflineMs).toBe(18000);
    expect(logs.some((l) => l.code === "E_RECOVERED")).toBe(true);
    t.record({ now: 22000, ok: false, httpStatus: 401, errorCode: "E_AUTH_EXPIRED" }, sink);
    expect(t.status.state).toBe("auth_expired");
    expect(t.status.nextRetryAt).toBeNull();
    t.record({ now: 24000, ok: false, errorCode: "E_FINGERPRINT_MISMATCH" }, sink);
    expect(t.status.state).toBe("insecure");
  });

  it("心跳 60s WARN、180s ERROR 与工况描述优先级", () => {
    expect(describeCondition({ heartbeatAgeMs: 61000 })).toBe("collect_stale");
    expect(describeCondition({ stoppedReason: "heat_stop", paused: false })).toBe("heat_stop");
    expect(describeCondition({ paused: true, masked: true })).toBe("paused");
    expect(describeCondition({ throttled: true })).toBe("throttled");
    expect(describeCondition({ heartbeatAgeMs: 200000, mode: "idle", stoppedReason: "low_battery_stop" })).toBe("low_battery_stop");
    const t = new ConnectionProbeTracker("d7", 0);
    t.record({ now: 0, ok: true, rttMs: 20, heartbeatAgeMs: 70000 }, sink);
    expect(logs.some((l) => l.code === "E_HEARTBEAT_STALE" && l.level === "WARN")).toBe(true);
    t.record({ now: 2000, ok: true, rttMs: 20, heartbeatAgeMs: 190000 }, sink);
    expect(logs.some((l) => l.code === "E_HEARTBEAT_STALE" && l.level === "ERROR")).toBe(true);
  });

  it("KPI 汇总、容量排队与 60 格可用率", () => {
    const a = new ConnectionProbeTracker("a", 0);
    const b = new ConnectionProbeTracker("b", 0);
    a.record({ now: 1000, ok: true, rttMs: 40 }, sink);
    a.record({ now: 2000, ok: true, rttMs: 60 }, sink);
    b.record({ now: 1000, ok: false }, sink);
    const now = 10_000;
    const events: SecurityEvent[] = [{ id: 1, type: "person", title: "有人", deviceId: 1, occurredAt: new Date(now - 1000).toLocaleString("zh-CN"), confidence: 0.9, locked: false, read: false, clipAvailable: false, prevSeconds: 0, occurredAtMs: now - 1000 }];
    const kpi = summarizeFleet([a, b], events, now);
    expect(kpi.online).toBe(1);
    expect(kpi.total).toBe(2);
    expect(kpi.avgLatencyP50).toBe(50);
    expect(kpi.probeSuccessRate).toBeCloseTo(2 / 3, 5);
    expect(kpi.events24h).toBe(1);
    expect(median([1, 2, 3])).toBe(2);
    const q = planProbeQueue(["1", "2", "3", "4", "5", "6"].map((id) => ({ id })));
    expect(q.active).toEqual(["1", "2", "3", "4"]);
    expect(q.queued).toEqual(["5", "6"]);
    expect(q.overCapacity).toBe(true);
    const local = planProbeQueue([{ id: "pc", local: true }, ...["1", "2", "3", "4"].map((id) => ({ id }))]);
    expect(local.active).toContain("pc");
    expect(local.active).toHaveLength(5);
  });

  it("日志中心每设备 5000 条上限、筛选与脱敏复制", () => {
    const store = new ConnectionLogStore();
    for (let i = 0; i < 5002; i += 1) {
      store.add({ id: `l${i}`, t: i, deviceId: "dev", level: i % 2 ? "WARN" : "INFO", category: "STATE", code: "E_PROBE_OK", message: `消息 ${i}` });
    }
    store.add({ id: "other", t: 1, deviceId: "dev2", level: "ERROR", category: "AUTH", code: "E_AUTH_EXPIRED", message: "token=abc123 泄漏测试" });
    expect(store.forDevice("dev")).toHaveLength(5000);
    expect(store.filter({ level: "ERROR" })).toHaveLength(1);
    expect(store.filter({ category: "AUTH", keyword: "abc" })).toHaveLength(1);
    expect(scanSensitive("token=abc123")).not.toHaveLength(0);
  });

  it("本地异常通知 60 秒冷却去重", () => {
    const sent: string[] = [];
    const notifier = new LocalAlertNotifier((alert) => sent.push(alert.code));
    const t = new ConnectionProbeTracker("d8", 0);
    for (let i = 0; i < 5; i += 1) t.record({ now: i * 2000, ok: false }, sink);
    expect(t.status.state).toBe("offline");
    expect(notifier.evaluate("d8", t.status, 10_000)?.code).toBe("E_DEVICE_OFFLINE");
    expect(notifier.evaluate("d8", t.status, 30_000)).toBeNull();
    expect(notifier.evaluate("d8", t.status, 70_000)?.code).toBe("E_DEVICE_OFFLINE");
    expect(sent).toEqual(["E_DEVICE_OFFLINE", "E_DEVICE_OFFLINE"]);
  });

  it("错过事件摘要：无新增返回 null，有新增取最近 3 条", () => {
    const events: SecurityEvent[] = [1, 2, 3, 4].map((id) => ({ id, type: "motion", title: `事件${id}`, deviceId: 1, occurredAt: `t${id}`, confidence: 0.8, locked: false, read: false, clipAvailable: false, prevSeconds: 0, occurredAtMs: 5000 + id * 1000 }));
    expect(summarizeMissedEvents([], 1000)).toBeNull();
    const summary = summarizeMissedEvents(events, 1000);
    expect(summary?.count).toBe(4);
    expect(summary?.top.map((item) => item.id)).toEqual([2, 3, 4]);
    expect(summarizeMissedEvents(events, 10_000)).toBeNull();
  });

  it("诊断包脱敏 Markdown+JSON，文件名含设备名，500 日志/180 样本", () => {
    const tracker = new ConnectionProbeTracker("d9", 0);
    for (let i = 0; i < 200; i += 1) tracker.record({ now: i * 2000, ok: true, rttMs: 30 }, sink);
    const leaks: ConnectionLog[] = [{ id: "x", t: 1, deviceId: "d9", level: "WARN", category: "AUTH", code: "E_AUTH_DENIED", message: "Authorization Bearer secret-token-12345?token=abcdef" }];
    const bundle = buildDiagnosticBundle({ name: "客厅 设备", host: "192.168.1.10", port: 8080, role: "Owner", securityMode: "https-pinned", fingerprint: "AA:BB:CC:DD:EE:FF:00:11" }, tracker, leaks, 1_000_000);
    expect(bundle.filename).toContain("quietsentry-diagnostic-");
    expect(scanSensitive(bundle.markdown)).toHaveLength(0);
    expect(scanSensitive(bundle.json)).toHaveLength(0);
    expect(bundle.markdown).toContain("[redacted]");
    const parsed = JSON.parse(bundle.json);
    expect(parsed.samples).toHaveLength(180);
    expect(parsed.device.fingerprintPrefix).toHaveLength(12);
    expect(parsed.logs).toHaveLength(1);
  });

  it("新增异常触发：指纹变更、热降载、低电预警与免打扰抑制", () => {
    const sent: string[] = [];
    const suppressed: string[] = [];
    const night = new Date(2026, 0, 1, 23, 0).getTime();
    const quiet = { start: "22:00", end: "07:00" };
    const notifier = new LocalAlertNotifier((alert) => sent.push(alert.code), {
      quietHours: () => quiet,
      onSuppressed: (alert) => suppressed.push(alert.code),
    });
    const tracker = new ConnectionProbeTracker("d10", 0);
    tracker.record({ now: 0, ok: true, rttMs: 20, thermal: 2 }, sink);
    const base = { ...tracker.status, state: "online" as const, condition: "normal" as const };
    const heatStatus = { ...base, lastSample: { ...base.lastSample!, thermal: 2, battery: null, errorCode: null } };
    expect(notifier.evaluate("d10", heatStatus, night + 1000)).toBeNull();
    expect(suppressed).toContain("E_COND_HEAT");
    const lowBatteryStatus = { ...base, lastSample: { ...base.lastSample!, thermal: null, battery: 15, errorCode: null } };
    expect(notifier.evaluate("d10", lowBatteryStatus, night + 3000)).toBeNull();
    expect(suppressed).toContain("E_COND_LOW_BATTERY");
    tracker.record({ now: 4000, ok: false, errorCode: "E_FINGERPRINT_CHANGED" }, sink);
    expect(notifier.evaluate("d10", tracker.status, night + 5000)?.code).toBe("E_FINGERPRINT_CHANGED");
    expect(sent).toContain("E_FINGERPRINT_CHANGED");
    const authExpired = { ...base, state: "auth_expired" as const, lastSample: { ...base.lastSample!, thermal: null, battery: null, errorCode: "E_AUTH_EXPIRED" } };
    expect(notifier.evaluate("d10", authExpired, night + 6000)?.code).toBe("E_AUTH_EXPIRED");
    expect(sent).toContain("E_AUTH_EXPIRED");
    const urgent = new LocalAlertNotifier((alert) => sent.push(alert.code), { quietHours: () => quiet });
    const status = {
      ...base,
      lastSample: { ...base.lastSample!, thermal: null, battery: null, errorCode: "E_FINGERPRINT_CHANGED" },
    };
    expect(urgent.evaluate("d10", status, night)?.code).toBe("E_FINGERPRINT_CHANGED");
  });

  it("诊断包附 PC 摄像头节点摘要与最近 CAMERA 日志并脱敏", () => {
    const tracker = new ConnectionProbeTracker("d11", 0);
    const cameraLogs: ConnectionLog[] = [
      { id: "c1", t: 1, deviceId: "pc", level: "INFO", category: "CAMERA", code: "E_CAM_NODE_STARTED", message: "节点启动 https://10.0.0.2:8443 pairCode=482913 recoveryCode=AB12-CD34" },
      { id: "c2", t: 2, deviceId: "pc", level: "WARN", category: "CAMERA", code: "E_CAM_FRAME_DROP", message: "帧 data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ" },
    ];
    const bundle = buildDiagnosticBundle(
      { name: "PC 摄像头", host: "127.0.0.1", port: 8443, role: "Owner", securityMode: "https-pinned", fingerprint: "11:22:33:44:55:66:77:88" },
      tracker,
      cameraLogs,
      2_000_000,
      {
        nodeRunning: true,
        cameraRunning: true,
        paused: false,
        masked: false,
        httpPort: 8080,
        httpsPort: 8443,
        watching: 1,
        maxViewers: 3,
        grants: 1,
        mdnsName: "quietsentry-pc.local",
        identityFingerprint: "AA:BB:CC:DD:EE:FF:00:11",
        tlsFingerprint: "SHA256:abcdef0123456789",
      },
    );
    const parsed = JSON.parse(bundle.json);
    expect(parsed.pcCamera.nodeRunning).toBe(true);
    expect(parsed.pcCamera.httpsPort).toBe(8443);
    expect(parsed.cameraLogs.length).toBeGreaterThan(0);
    expect(bundle.markdown).toContain("本机 PC 摄像头节点");
    expect(scanSensitive(bundle.markdown)).toHaveLength(0);
    expect(scanSensitive(bundle.json)).toHaveLength(0);
    expect(bundle.json).not.toContain("482913");
    expect(bundle.json).not.toContain("data:image");
  });
});
