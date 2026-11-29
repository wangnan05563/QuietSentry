import { describe, expect, it } from "vitest";
import { eventHour, eventInRange, filterEvents } from "./eventFilter";
import type { SecurityEvent } from "./types";

const events = [
  { id: 1, occurredAt: "今天 09:12:00" },
  { id: 2, occurredAt: "今天 13:56:07" },
  { id: 3, occurredAt: "昨天 22:00:00" },
] as SecurityEvent[];

describe("T06717 事件时间线筛选", () => {
  it("解析今天事件小时", () => {
    expect(eventHour("今天 14:32:18")).toBe(14);
    expect(eventHour("昨天 22:00:00")).toBeNull();
  });

  it("上午/下午范围严格按小时", () => {
    expect(eventInRange("今天 09:12:00", "am")).toBe(true);
    expect(eventInRange("今天 13:56:07", "am")).toBe(false);
    expect(eventInRange("今天 13:56:07", "pm")).toBe(true);
    expect(eventInRange("昨天 22:00:00", "pm")).toBe(false);
  });

  it("全部范围保留所有事件", () => {
    expect(filterEvents(events, "all")).toHaveLength(3);
    expect(filterEvents(events, "am").map((event) => event.id)).toEqual([1]);
    expect(filterEvents(events, "pm").map((event) => event.id)).toEqual([2]);
  });
});
