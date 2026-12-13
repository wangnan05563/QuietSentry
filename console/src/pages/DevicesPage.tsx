import { Activity, Ban, Eye, Plus, Radar, Trash2, Users } from "lucide-react";
import { MAX_MANAGED_DEVICES } from "../domain";
import { roleLabels, stateLabels } from "../data";
import { stateAction, stateLabel } from "../crossStatus";
import { streamProfile } from "../streamStore";
import { Icon } from "../icons";
import type { Device } from "../types";
import { IconButton } from "../ui/IconButton";
import { ACTION_COPY } from "../ui/actions";
import { deviceStateTone } from "./statusTone";

export function DevicesPage({
  devices,
  managedCount,
  onAdd,
  onView,
  onDiagnose,
  onRemove,
  onAuthorize,
}: {
  devices: Device[];
  managedCount: number;
  onAdd: () => void;
  onView: (device: Device) => void;
  onDiagnose: (device: Device) => void;
  onRemove: (device: Device) => void;
  onAuthorize: (device: Device) => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <span className="badge brand">最多管理 5 台</span> 局域网接入
          </div>
          <h1>设备管理</h1>
          <p>授权身份、并发连接与 Console 管理数量分别计数。</p>
        </div>
        <div className="head-actions">
          <IconButton
            icon={Plus}
            label={ACTION_COPY.devicesAdd.label}
            description={ACTION_COPY.devicesAdd.description}
            tone="primary"
            onClick={onAdd}
          />
        </div>
      </div>
      <section className="panel" aria-labelledby="deviceListTitle">
        <div className="panel-head">
          <div>
            <h2 id="deviceListTitle">已授权设备</h2>
            <p>每台 Android 最多 5 个观看端身份、5 路并发观看</p>
          </div>
          <span className="badge">{managedCount} / {MAX_MANAGED_DEVICES}</span>
        </div>
        <div className="discovery-banner">
          <span className="status-dot warn" />
          <div>
            <strong>发现 1 台不安全设备</strong>
            <p>HTTP-only 设备只能显示公开发现信息，不能配对或发送令牌。</p>
          </div>
          <IconButton
            icon={Radar}
            label={ACTION_COPY.viewDiscovery.label}
            description={ACTION_COPY.viewDiscovery.description}
            size="sm"
            onClick={onAdd}
          />
        </div>
        <article className="device-card insecure-card" aria-label="HTTP-only 不安全设备">
          <div className="device-card-head">
            <span className="device-icon warn">
              <Icon name="eyeOff" />
            </span>
            <div>
              <h3>后院摄像头 · 公开发现信息</h3>
              <p>192.168.1.57:8080</p>
            </div>
            <span className="badge danger">不安全</span>
          </div>
          <div className="notice danger">
            HTTP-only：端口 8080 不提供 TLS。Console 不会向该设备发送配对码、邀请令牌、事件或控制命令。
          </div>
          <div className="device-actions">
            <IconButton
              icon={Ban}
              label={ACTION_COPY.cannotPair.label}
              description={ACTION_COPY.cannotPair.description}
              tone="ghost"
              disabled
            />
            <span className="settings-meta">仅显示设备名、地址与端口；未配对设备不展示事件或私密状态。</span>
          </div>
        </article>
        <div className="device-grid">
          {devices.map((device) => (
            <article className="device-card" key={device.id}>
              <div className="device-card-head">
                <span className="device-icon">
                  <Icon name="camera" />
                </span>
                <div>
                  <h3>{device.name}</h3>
                  <p>
                    {device.host}:{device.port}
                  </p>
                </div>
                <span className={`badge ${deviceStateTone[device.state]}`} title={`${stateLabel(device.state)}：${stateAction(device.state)}`}>{stateLabels[device.state]}</span>
              </div>
              <p className="device-recovery">恢复路径：{stateAction(device.state)}</p>
              <div className="device-facts">
                <div>
                  <span>角色</span>
                  <strong>{roleLabels[device.role]}</strong>
                </div>
                <div>
                  <span>安全模式</span>
                  <strong>{device.securityMode === "https-pinned" ? "HTTPS + pin" : "HTTP-only"}</strong>
                </div>
                <div>
                  <span>码流</span>
                  <strong>{streamProfile(device.stream).label} · MJPEG</strong>
                </div>
                <div>
                  <span>授权身份</span>
                  <strong>{device.authorizedCount} / 5</strong>
                </div>
              </div>
              <div className="device-actions">
                <IconButton
                  icon={Eye}
                  label={ACTION_COPY.deviceView.label}
                  description={ACTION_COPY.deviceView.description(device.name)}
                  size="sm"
                  onClick={() => onView(device)}
                />
                <IconButton
                  icon={Activity}
                  label={ACTION_COPY.deviceDiagnose.label}
                  description={ACTION_COPY.deviceDiagnose.description(device.name)}
                  size="sm"
                  onClick={() => onDiagnose(device)}
                />
                <IconButton
                  icon={Users}
                  label={ACTION_COPY.deviceAuthorize.label}
                  description={ACTION_COPY.deviceAuthorize.description(device.name)}
                  size="sm"
                  onClick={() => onAuthorize(device)}
                />
                <IconButton
                  icon={Trash2}
                  label={ACTION_COPY.deviceRemove.label}
                  description={ACTION_COPY.deviceRemove.description(device.name)}
                  size="sm"
                  tone="danger"
                  onClick={() => onRemove(device)}
                />
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
