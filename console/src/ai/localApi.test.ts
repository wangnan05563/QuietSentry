import { describe, expect, it } from "vitest";
import {
  LOCAL_API_STORAGE_KEY,
  LocalReadonlyApi,
  buildWebhookPayload,
  isLanHost,
  localApiDocs,
  type LocalApiResources,
} from "./localApi";

const resources: LocalApiResources = {
  events: [
    {
      eventId: "e1",
      deviceId: "dev-1",
      type: "human",
      occurredAt: 1000,
      confidence: 0.9,
      label: "person",
      snapshotDataUrl: "data:image/jpeg;base64,AAAA",
      clipPath: "D:\\secret\\clip.mp4",
      framePath: "C:\\secret\\frame.jpg",
    },
    {
      eventId: "e2",
      deviceId: "dev-2",
      type: "sound",
      occurredAt: 2000,
      confidence: 0.7,
    },
  ],
  observations: [
    {
      id: "obs-1",
      eventId: "e1",
      sceneId: "scene-baby",
      summary: "宝宝在婴儿床醒来",
      labels: ["baby_awake"],
      confidence: 0.88,
      severity: "watch",
      state: "confirmed",
      uncertain: false,
      createdAt: 1100,
      evidenceFrames: [
        { index: 0, atMs: 0, purpose: "during", hash: "abc123", ref: "D:\\secret\\frame.jpg" },
        { index: 1, atMs: 1000, purpose: "post", hash: "def456", ref: "/tmp/frame.jpg" },
      ],
      rawPath: "C:\\secret\\obs.jpg",
    },
  ],
  scenes: [
    { sceneId: "scene-baby", name: "宝宝看护", enabled: true, version: 2, snapshotPath: "C:\\secret\\scene.jpg" },
    { sceneId: "scene-door", name: "门口提醒", enabled: false, version: 1 },
  ],
  devices: [
    {
      id: "dev-1",
      name: "客厅",
      status: "online",
      online: true,
      token: "device-secret-token",
      streamUrl: "http://192.168.1.9/stream",
      path: "C:\\secret\\device.bin",
    },
  ],
};

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    },
  };
}

async function enabledApi(now = 10_000) {
  const { map, storage } = memoryStorage();
  const api = new LocalReadonlyApi({ storage });
  api.setEnabled(true, { confirmed: true, now });
  const { token, record } = await api.issueToken("HA", { now });
  return { api, token, record, map, storage };
}

function request(token: string, path: string, options: Partial<{ method: string; now: number; remoteAddress: string; host: string }> = {}) {
  let current = options.now ?? 10_000;
  return async () => {
    current += 1;
    return {
      token,
      now: current,
      method: options.method ?? "GET",
      path,
      remoteAddress: options.remoteAddress ?? "192.168.1.20",
      host: options.host ?? "192.168.1.10:8787",
    };
  };
}

describe("只读本地 API（T09077）", () => {
  it("默认关闭；开启需二次确认；关闭后撤销全部 token 且旧 token 失效", async () => {
    const { storage } = memoryStorage();
    const api = new LocalReadonlyApi({ storage });
    expect(api.snapshot().config.enabled).toBe(false);
    expect((await api.handle({ method: "GET", path: "/api/ai/events", remoteAddress: "192.168.1.2", host: "192.168.1.1:8787", now: 1 }, resources)).status).toBe(403);
    expect(() => api.setEnabled(true)).toThrow(/二次确认/);
    expect(api.snapshot().config.enabled).toBe(false);
    api.setEnabled(true, { confirmed: true, now: 100 });
    const { token } = await api.issueToken("readonly", { now: 101 });
    const ok = await api.handle((await request(token, "/api/ai/events")()), resources);
    expect(ok.status).toBe(200);
    api.setEnabled(false, { now: 200 });
    expect(api.snapshot().tokens.every((item) => item.revokedAt !== undefined)).toBe(true);
    api.setEnabled(true, { confirmed: true, now: 300 });
    const stale = await api.handle((await request(token, "/api/ai/events")()), resources);
    expect(stale.status).toBe(401);
  });

  it("token 仅显示一次，持久化只保存哈希与指纹，不泄露明文或 hash", async () => {
    const { api, token, record, map } = await enabledApi();
    expect(token).toMatch(/^qs_lr_/);
    expect(record.fingerprint).toHaveLength(12);
    expect(record).not.toHaveProperty("hash");
    const raw = map.get(LOCAL_API_STORAGE_KEY) ?? "";
    expect(raw).not.toContain(token);
    expect(raw).toContain(record.fingerprint);
    expect(JSON.stringify(api.snapshot())).not.toContain(token);
    expect(JSON.stringify(api.snapshot())).not.toContain("hash");
  });

  it("仅允许局域网/回环/自组网地址，公网拒绝", async () => {
    expect(isLanHost("127.0.0.1")).toBe(true);
    expect(isLanHost("localhost:8787")).toBe(true);
    expect(isLanHost("192.168.1.5:8787")).toBe(true);
    expect(isLanHost("10.0.0.2")).toBe(true);
    expect(isLanHost("172.20.3.4")).toBe(true);
    expect(isLanHost("100.100.1.2")).toBe(true);
    expect(isLanHost("192.168.1.5.ts.net")).toBe(true);
    expect(isLanHost("pc.local")).toBe(true);
    expect(isLanHost("fd12:3456::1")).toBe(true);
    expect(isLanHost("fe80::1")).toBe(true);
    expect(isLanHost("8.8.8.8")).toBe(false);
    expect(isLanHost("172.15.0.1")).toBe(false);
    expect(isLanHost("api.example.com")).toBe(false);
    const { api, token } = await enabledApi();
    const blocked = await api.handle((await request(token, "/api/ai/events", { remoteAddress: "8.8.8.8" })()), resources);
    expect(blocked.status).toBe(403);
    expect((blocked.body as { error: { code: string } }).error.code).toBe("forbidden_network");
    const badHost = await api.handle((await request(token, "/api/ai/events", { host: "evil.example.com" })()), resources);
    expect(badHost.status).toBe(403);
    const lan = await api.handle((await request(token, "/api/ai/events")()), resources);
    expect(lan.status).toBe(200);
  });

  it("未授权 401，撤销后立即失效，支持按指纹撤销与一键撤销", async () => {
    const { api, token, record } = await enabledApi();
    expect((await api.handle((await request("bad", "/api/ai/events")()), resources)).status).toBe(401);
    expect((await api.handle({ method: "GET", path: "/api/ai/events", remoteAddress: "192.168.1.2", host: "192.168.1.1", now: 1 }, resources)).status).toBe(401);
    expect(api.revokeToken(record.fingerprint, 200)).toBe(true);
    const revoked = await api.handle((await request(token, "/api/ai/events")()), resources);
    expect(revoked.status).toBe(401);
    const second = await api.issueToken("second", { now: 210 });
    const third = await api.issueToken("third", { now: 220 });
    expect(api.snapshot().tokens.filter((item) => item.revokedAt === undefined).length).toBe(2);
    expect(api.revokeAll(300)).toBe(2);
    expect((await api.handle((await request(second.token, "/api/ai/events")()), resources)).status).toBe(401);
    expect((await api.handle((await request(third.token, "/api/ai/events")()), resources)).status).toBe(401);
  });

  it("只读端点返回结构化字段，剔除原始帧路径/图片数据/密钥", async () => {
    const { api, token } = await enabledApi();
    const r = await request(token, "/api/ai/events?type=human&since=500&until=1500", { now: 1000 });
    const events = await api.handle((await r()), resources);
    expect(events.status).toBe(200);
    const eventBody = JSON.stringify(events.body);
    expect(eventBody).toContain("e1");
    expect(eventBody).not.toContain("e2");
    expect(eventBody).not.toContain("snapshotDataUrl");
    expect(eventBody).not.toContain("clipPath");
    expect(eventBody).not.toContain("secret");

    const observations = await api.handle((await request(token, "/api/ai/observations?sceneId=scene-baby", { now: 1100 })()), resources);
    expect(observations.status).toBe(200);
    const obsBody = JSON.stringify(observations.body);
    expect(obsBody).toContain("宝宝在婴儿床醒来");
    expect(obsBody).not.toContain("secret");
    expect(obsBody).not.toContain('"ref"');
    expect(obsBody).not.toContain("rawPath");
    expect(obsBody).toContain("evidence://obs-1/abc123");

    const scenes = await api.handle((await request(token, "/api/ai/scenes?enabled=true", { now: 1200 })()), resources);
    expect(scenes.status).toBe(200);
    const sceneBody = JSON.stringify(scenes.body);
    expect(sceneBody).toContain("scene-baby");
    expect(sceneBody).not.toContain("scene-door");
    expect(sceneBody).not.toContain("snapshotPath");

    const devices = await api.handle((await request(token, "/api/ai/devices", { now: 1300 })()), resources);
    expect(devices.status).toBe(200);
    const deviceBody = JSON.stringify(devices.body);
    expect(deviceBody).toContain("客厅");
    expect(deviceBody).not.toContain("device-secret-token");
    expect(deviceBody).not.toContain("streamUrl");
    expect(deviceBody).not.toContain("secret");
  });

  it("任何写操作返回 403，不提供 shell/文件系统", async () => {
    const { api, token } = await enabledApi();
    for (const [method, path] of [
      ["POST", "/api/ai/scenes"],
      ["PUT", "/api/ai/feedback"],
      ["PATCH", "/api/ai/scenes"],
      ["DELETE", "/api/ai/observations"],
      ["POST", "/api/ai/shell"],
    ]) {
      const response = await api.handle((await request(token, path, { method, now: 10_000 + Math.floor(Math.random() * 0) })()), resources);
      expect(response.status).toBe(403);
      expect((response.body as { error: { code: string } }).error.code).toBe("write_forbidden");
    }
  });

  it("每 token 独立令牌桶限流：突发 10，第 11 次 429 并带 Retry-After，时间推进后恢复", async () => {
    const { api, token } = await enabledApi();
    const { token: other } = await api.issueToken("other", { now: 10_001 });
    let now = 20_000;
    for (let i = 0; i < 10; i += 1) {
      now += 1;
      const ok = await api.handle({ method: "GET", path: "/api/ai/events", token, remoteAddress: "192.168.1.2", host: "192.168.1.1", now }, resources);
      expect(ok.status).toBe(200);
    }
    now += 1;
    const limited = await api.handle({ method: "GET", path: "/api/ai/events", token, remoteAddress: "192.168.1.2", host: "192.168.1.1", now }, resources);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    const otherOk = await api.handle({ method: "GET", path: "/api/ai/events", token: other, remoteAddress: "192.168.1.2", host: "192.168.1.1", now }, resources);
    expect(otherOk.status).toBe(200);
    now += 1000;
    const recovered = await api.handle({ method: "GET", path: "/api/ai/events", token, remoteAddress: "192.168.1.2", host: "192.168.1.1", now }, resources);
    expect(recovered.status).toBe(200);
  });

  it("审计完整且区分只读/owner 可见范围，不记录 token 明文或原图路径", async () => {
    const { api, token: readToken } = await enabledApi();
    const { token: ownerToken } = await api.issueToken("owner", { role: "owner", now: 10_002 });
    await api.handle((await request(readToken, "/api/ai/events?limit=1", { now: 11_000 })()), resources);
    await api.handle((await request(readToken, "/api/ai/scenes", { method: "POST", now: 11_001 })()), resources);
    await api.handle((await request(ownerToken, "/api/ai/devices", { now: 11_002 })()), resources);

    const readAudit = await api.handle((await request(readToken, "/api/ai/audit", { now: 11_003 })()), resources);
    expect(readAudit.status).toBe(200);
    const readEntries = (readAudit.body as { data: Array<Record<string, unknown>> }).data;
    expect(readEntries.length).toBeGreaterThanOrEqual(2);
    expect(readEntries.every((entry) => entry.status !== undefined && entry.durationMs === 0)).toBe(true);
    const readBody = JSON.stringify(readAudit.body);
    expect(readBody).not.toContain(readToken);
    expect(readBody).not.toContain(ownerToken);
    expect(readBody).not.toContain("secret");

    const ownerAudit = await api.handle((await request(ownerToken, "/api/ai/audit", { now: 11_004 })()), resources);
    const ownerEntries = (ownerAudit.body as { data: Array<Record<string, unknown>> }).data;
    expect(ownerEntries.length).toBeGreaterThanOrEqual(readEntries.length);
    const statuses = ownerEntries.map((entry) => entry.status);
    expect(statuses).toContain(200);
    expect(statuses).toContain(403);
    const sample = ownerEntries[0];
    for (const key of ["at", "tokenFingerprint", "method", "path", "status", "durationMs"]) {
      expect(sample).toHaveProperty(key);
    }
    expect(JSON.stringify(ownerAudit.body)).not.toContain(readToken);
    expect(JSON.stringify(ownerAudit.body)).not.toContain(ownerToken);
  });

  it("Webhook 适配只输出结构化摘要与证据引用，文档含 HA 示例", async () => {
    const { api, token } = await enabledApi();
    const res = await api.handle((await request(token, "/api/ai/observations", { now: 12_000 })()), resources);
    const obs = (res.body as { data: Array<Record<string, unknown>> }).data[0];
    const payload = buildWebhookPayload(obs, { type: "human", deviceId: "dev-1", occurredAt: 1000, confidence: 0.9 });
    expect(payload.type).toBe("quietsentry.observation");
    expect(payload.observationId).toBe("obs-1");
    expect(payload.evidenceRefs).toEqual(["evidence://obs-1/abc123", "evidence://obs-1/def456"]);
    const text = JSON.stringify(payload);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("frame.jpg");
    expect(localApiDocs()).toContain("/api/ai/observations");
    expect(localApiDocs()).toContain("Bearer <token>");
  });
});