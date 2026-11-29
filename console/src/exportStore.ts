import type { AuditEntry, Device, SecurityEvent } from "./types";

export function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function eventsToCsv(events: SecurityEvent[], devices: Device[]): string {
  const rows = [
    ["事件ID", "时间", "设备", "地址", "类型", "置信度", "锁定", "可回放", "已读"],
    ...events.map((event) => {
      const device = devices.find((item) => item.id === event.deviceId);
      return [
        event.id,
        event.occurredAt,
        device?.name ?? "未知设备",
        device ? `${device.host}:${device.port}` : "",
        event.type,
        `${event.confidence}%`,
        event.locked ? "是" : "否",
        event.clipAvailable ? "是" : "否",
        event.read ? "是" : "否",
      ];
    }),
  ];
  return `\ufeff${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function auditToText(entries: AuditEntry[]): string {
  return [
    "QuietSentry Console 脱敏审计",
    "时间 | 操作 | 结果",
    ...entries.map((entry) => `${entry.at} | ${entry.action} | ${entry.result}`),
  ].join("\n");
}
