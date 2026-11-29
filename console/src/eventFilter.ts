import type { SecurityEvent } from "./types";

export type EventTimeRange = "all" | "am" | "pm";

/** 事件时间形如「今天 14:32:18」；只接受可解析的今天时间。 */
export function eventHour(occurredAt: string): number | null {
  const match = occurredAt.match(/(\d{1,2}):(\d{2}):(\d{2})/);
  if (!occurredAt.startsWith("今天") || !match) return null;
  const hour = Number(match[1]);
  return hour >= 0 && hour < 24 ? hour : null;
}

export function eventInRange(occurredAt: string, range: EventTimeRange): boolean {
  if (range === "all") return true;
  const hour = eventHour(occurredAt);
  if (hour === null) return false;
  return range === "am" ? hour < 12 : hour >= 12;
}

export function filterEvents(events: SecurityEvent[], range: EventTimeRange): SecurityEvent[] {
  return events.filter((event) => eventInRange(event.occurredAt, range));
}
