import { Eye, FileDown } from "lucide-react";
import type { EventTimeRange } from "../eventFilter";
import { Icon } from "../icons";
import type { Device, SecurityEvent } from "../types";
import { IconButton } from "../ui/IconButton";
import { ACTION_COPY } from "../ui/actions";

export function EventsPage({
  devices,
  events,
  total,
  query,
  eventType,
  timeRange,
  onQuery,
  onType,
  onTimeRange,
  onExport,
  onOpenEvent,
}: {
  devices: Device[];
  events: SecurityEvent[];
  total: number;
  query: string;
  eventType: string;
  timeRange: EventTimeRange;
  onQuery: (value: string) => void;
  onType: (value: string) => void;
  onTimeRange: (value: EventTimeRange) => void;
  onExport: () => void;
  onOpenEvent: (event: SecurityEvent) => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">本地事件索引</span> 不补回离线视频
          </div>
          <h1>事件中心</h1>
          <p>筛选、回看、锁定与导出；前 5 秒来自 Android 持续分片。</p>
        </div>
        <div className="head-actions">
          <IconButton
            icon={FileDown}
            label={ACTION_COPY.exportEvents.label}
            description={ACTION_COPY.exportEvents.description}
            tone="primary"
            onClick={onExport}
          />
        </div>
      </div>
      <section className="panel" aria-label="事件筛选与列表">
        <div className="filters">
          <label className="field">
            <span>搜索设备或事件</span>
            <div className="input-with-icon">
              <Icon name="search" size={16} />
              <input
                className="input"
                type="search"
                value={query}
                placeholder="例如：前门、人形"
                autoComplete="off"
                onChange={(event) => onQuery(event.target.value)}
              />
            </div>
          </label>
          <label className="field">
            <span>事件类型</span>
            <select className="select" value={eventType} onChange={(event) => onType(event.target.value)}>
              <option value="all">全部类型</option>
              <option value="person">人形</option>
              <option value="motion">移动</option>
              <option value="sound">声音</option>
            </select>
          </label>
          <label className="field">
            <span>时间范围</span>
            <select
              className="select"
              value={timeRange}
              onChange={(event) => onTimeRange(event.target.value as EventTimeRange)}
            >
              <option value="all">全部演示数据</option>
              <option value="am">今天上午 00:00–12:00</option>
              <option value="pm">今天下午 12:00–24:00</option>
            </select>
          </label>
        </div>
        <div className="table-wrap">
          <table className="event-table">
            <thead>
              <tr>
                <th scope="col">事件</th>
                <th scope="col">设备</th>
                <th scope="col">时间</th>
                <th scope="col">置信度</th>
                <th scope="col">状态</th>
                <th scope="col">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const device = devices.find((item) => item.id === event.deviceId);
                return (
                  <tr key={event.id}>
                    <td>
                      <strong>{event.title}</strong>
                    </td>
                    <td>{device?.name ?? "未知设备"}</td>
                    <td>{event.occurredAt}</td>
                    <td>{event.confidence}%</td>
                    <td>
                      {event.source === "real" && <span className="badge brand">真机</span>}{" "}
                      {event.locked ? <span className="badge warn">已锁定</span> : <span className="badge">普通</span>}
                    </td>
                    <td>
                      <IconButton
                        icon={Eye}
                        label={ACTION_COPY.eventDetail.label}
                        description={ACTION_COPY.eventDetail.description(event.title)}
                        size="sm"
                        tone="ghost"
                        className="table-icon-button"
                        onClick={() => onOpenEvent(event)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {events.length === 0 && <div className="empty-state">没有符合条件的事件，共 {total} 条记录。</div>}
      </section>
    </>
  );
}
