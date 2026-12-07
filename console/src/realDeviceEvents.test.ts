import { describe, expect, it, beforeEach } from "vitest";
import {
  eventRefreshSince,
  formatEventTime,
  mapRealEvent,
  mergeRealDeviceEvents,
  nextEventCursor,
  resetRealEventIdsForTest,
  sortSecurityEvents,
  type RawRealEvent,
} from "./realDeviceEvents";
import type { Device, SecurityEvent } from "./types";

function device(overrides: Partial<Device> = {}): Device {
  return {
    id: 1700000000001,
    name: "SM-G9980",
    host: "127.0.0.1",
    port: 18444,
    role: "Member",
    state: "online",
    securityMode: "https-pinned",
    resolution: "真机 JPEG",
    fps: 25,
    latency: "USB",
    stream: "main",
    scene: "room",
    authorizedCount: 3,
    real: true,
    ...overrides,
  };
}

function raw(overrides: Partial<RawRealEvent> = {}): RawRealEvent {
  return {
    id: 1796400000000,
    type: "person",
    occurredAt: 1796400000000,
    confidence: 93,
    hasClip: true,
    hasPrev: false,
    clipOffsetMs: 5200,
    locked: false,
    read: false,
    ...overrides,
  };
}

const NOW = new Date("2026-12-05T10:00:00+08:00");

describe("formatEventTime", () => {
  it("labels today and yesterday relative to now", () => {
    expect(formatEventTime(new Date("2026-12-05T09:08:07+08:00").getTime(), NOW)).toBe("今天 09:08:07");
    expect(formatEventTime(new Date("2026-12-04T23:59:00+08:00").getTime(), NOW)).toBe("昨天 23:59:00");
    expect(formatEventTime(new Date("2026-12-01T08:05:06+08:00").getTime(), NOW)).toBe("12-01 08:05:06");
  });
});

describe("mapRealEvent", () => {
  beforeEach(() => resetRealEventIdsForTest());

  it("maps device event fields onto the Console event model", () => {
    const event = mapRealEvent(raw({ type: "sound", confidence: 77.4 }), device(), NOW);
    expect(event.title).toBe("SM-G9980检测到异常声音");
    expect(event.type).toBe("sound");
    expect(event.deviceId).toBe(1700000000001);
    expect(event.confidence).toBe(77);
    expect(event.clipAvailable).toBe(true);
    expect(event.prevSeconds).toBe(0);
    expect(event.mainStartSeconds).toBe(0.2);
    expect(event.source).toBe("real");
    expect(event.remoteId).toBe(1796400000000);
    expect(event.occurredAtMs).toBe(1796400000000);
    expect(event.id).toBeLessThan(0);
  });

  it("only borrows a prev tail when the device really kept the previous segment", () => {
    const withPrev = mapRealEvent(
      raw({ id: 71, hasPrev: true, clipOffsetMs: 2379 }),
      device(),
      NOW,
    );
    expect(withPrev.prevSeconds).toBe(2.6);
    expect(withPrev.mainStartSeconds).toBe(0);

    const noPrev = mapRealEvent(
      raw({ id: 72, hasPrev: false, clipOffsetMs: 2379 }),
      device(),
      NOW,
    );
    expect(noPrev.prevSeconds).toBe(0);
    expect(noPrev.mainStartSeconds).toBe(0);
  });

  it("starts the main clip five seconds before an event deep inside the segment", () => {
    const event = mapRealEvent(
      raw({ id: 73, hasPrev: false, clipOffsetMs: 15254 }),
      device(),
      NOW,
    );
    expect(event.prevSeconds).toBe(0);
    expect(event.mainStartSeconds).toBe(10.3);
  });

  it("falls back to motion for unknown types and clamps confidence", () => {
    const event = mapRealEvent(raw({ type: "explosion", confidence: 140 }), device(), NOW);
    expect(event.type).toBe("motion");
    expect(event.title).toBe("SM-G9980检测到移动");
    expect(event.confidence).toBe(100);
  });

  it("marks clip availability from main or previous clip", () => {
    expect(mapRealEvent(raw({ hasClip: false, hasPrev: false }), device(), NOW).clipAvailable).toBe(false);
    expect(mapRealEvent(raw({ hasClip: false, hasPrev: true }), device(), NOW).clipAvailable).toBe(true);
  });
});

describe("mergeRealDeviceEvents", () => {
  beforeEach(() => resetRealEventIdsForTest());

  const demoEvent: SecurityEvent = {
    id: 101,
    type: "person",
    title: "前门检测到人形",
    deviceId: 1,
    occurredAt: "今天 14:32:18",
    confidence: 96,
    locked: false,
    read: false,
    clipAvailable: true,
    prevSeconds: 5,
  };

  it("does not duplicate the same remote event on repeated polls", () => {
    const target = device();
    const first = [mapRealEvent(raw({ id: 11 }), target, NOW)];
    const mergedOnce = mergeRealDeviceEvents([demoEvent], target.id, first);
    const second = [mapRealEvent(raw({ id: 11 }), target, NOW)];
    const mergedTwice = mergeRealDeviceEvents(mergedOnce, target.id, second);
    expect(mergedTwice.filter((event) => event.source === "real")).toHaveLength(1);
    expect(mergedTwice).toHaveLength(2);
  });

  it("keeps the UI id and read flag of an already seen event", () => {
    const target = device();
    const first = [mapRealEvent(raw({ id: 21 }), target, NOW)];
    const seeded = mergeRealDeviceEvents([], target.id, first).map((event) => ({ ...event, read: true }));
    const again = [mapRealEvent(raw({ id: 21, read: false }), target, NOW)];
    const merged = mergeRealDeviceEvents(seeded, target.id, again);
    expect(merged[0].id).toBe(seeded[0].id);
    expect(merged[0].read).toBe(true);
  });

  it("refreshes clip availability when an event finishes recording after the first poll", () => {
    const target = device();
    const first = [mapRealEvent(raw({ id: 22, hasClip: false, hasPrev: false, clipOffsetMs: 0 }), target, NOW)];
    const seeded = mergeRealDeviceEvents([], target.id, first);
    expect(seeded[0].clipAvailable).toBe(false);

    const again = [
      mapRealEvent(raw({ id: 22, hasClip: true, hasPrev: false, clipOffsetMs: 5200 }), target, NOW),
    ];
    const merged = mergeRealDeviceEvents(seeded, target.id, again);
    expect(merged[0].id).toBe(seeded[0].id);
    expect(merged[0].clipAvailable).toBe(true);
    expect(merged[0].prevSeconds).toBe(0);
    expect(merged[0].mainStartSeconds).toBe(0.2);
  });

  it("keeps older real events when a lookback poll only returns recent ones", () => {
    const target = device();
    const older = mapRealEvent(raw({ id: 23, occurredAt: 1000, hasClip: false }), target, NOW);
    const newer = mapRealEvent(raw({ id: 24, occurredAt: 2000 }), target, NOW);
    const seeded = mergeRealDeviceEvents([], target.id, [older, newer]);
    const refreshed = [
      mapRealEvent(raw({ id: 24, occurredAt: 2000, hasClip: true }), target, NOW),
    ];
    const merged = mergeRealDeviceEvents(seeded, target.id, refreshed);
    expect(merged.filter((event) => event.source === "real")).toHaveLength(2);
    expect(merged.find((event) => event.remoteId === 23)?.clipAvailable).toBe(false);
    expect(merged.find((event) => event.remoteId === 24)?.clipAvailable).toBe(true);
  });

  it("keeps demo devices and other real devices untouched", () => {
    const first = device({ id: 1700000000001 });
    const second = device({ id: 1700000000002, name: "Pixel" });
    const events = mergeRealDeviceEvents(
      [demoEvent, ...mergeRealDeviceEvents([], second.id, [mapRealEvent(raw({ id: 31 }), second, NOW)])],
      first.id,
      [mapRealEvent(raw({ id: 41 }), first, NOW)],
    );
    expect(events.some((event) => event.id === demoEvent.id)).toBe(true);
    expect(events.filter((event) => event.deviceId === second.id)).toHaveLength(1);
    expect(events.filter((event) => event.deviceId === first.id)).toHaveLength(1);
  });

  it("orders real events newest first and keeps demo events after them", () => {
    const target = device();
    const older = mapRealEvent(raw({ id: 51, occurredAt: 1000 }), target, NOW);
    const newer = mapRealEvent(raw({ id: 52, occurredAt: 2000 }), target, NOW);
    const sorted = sortSecurityEvents([demoEvent, older, newer]);
    expect(sorted.map((event) => event.id)).toEqual([newer.id, older.id, demoEvent.id]);
  });
});

describe("nextEventCursor", () => {
  it("uses the newest occurredAt instead of the paging cursor", () => {
    const page = { events: [raw({ occurredAt: 1000 }), raw({ occurredAt: 2500 })], nextCursor: 999 };
    expect(nextEventCursor(500, page)).toBe(2500);
    expect(nextEventCursor(3000, page)).toBe(3000);
    expect(nextEventCursor(0, {})).toBe(0);
  });
});

describe("eventRefreshSince", () => {
  it("looks back two minutes so late clip attachment is re-fetched", () => {
    expect(eventRefreshSince(0)).toBe(0);
    expect(eventRefreshSince(1_000)).toBe(0);
    expect(eventRefreshSince(1796647040811)).toBe(1796647040811 - 120_000);
  });

  it("accepts an explicit lookback for tests and future tuning", () => {
    expect(eventRefreshSince(10_000, 5_000)).toBe(5_000);
  });
});
