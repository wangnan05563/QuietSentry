import { PC_NODE_HTTP_RANGE, PC_NODE_HTTPS_RANGE } from "./config";

/** NFR-PCM-S7：停止节点后 1 s 内必须关闭监听端口并注销 mDNS。 */
export const NODE_STOP_DEADLINE_MS = 1000;

export interface CameraNodeAdapter {
  listen(port: number): void;
  stopListening(): void;
  registerMdns(): void;
  unregisterMdns(): void;
}

export interface CameraNodeState {
  enabled: boolean;
  port: number | null;
  mdnsRegistered: boolean;
  enabledBy: "local-user" | null;
  startedAt: number | null;
  stoppedAt: number | null;
  portClosedAt: number | null;
  mdnsUnregisteredAt: number | null;
  stopWithinDeadline: boolean | null;
  /** 永久禁用 UPnP / NAT 穿透。 */
  upnpEnabled: false;
  natTraversal: "disabled";
}

/**
 * PC 摄像头节点服务开关（NFR-PCM-S7）：
 * - 默认关闭：构造时不监听端口、不注册 mDNS；
 * - 仅本机用户显式操作可开启（byUser=true）；
 * - 关闭时依次停止监听、注销 mDNS，并校验在 1s 内完成；
 * - 不启用 UPnP/NAT 穿透。
 */
export function createCameraNodeService(adapter: CameraNodeAdapter, options: { port?: number } = {}) {
  const port = options.port ?? PC_NODE_HTTP_RANGE[0];
  const validPort =
    (port >= PC_NODE_HTTP_RANGE[0] && port <= PC_NODE_HTTP_RANGE[1]) ||
    (port >= PC_NODE_HTTPS_RANGE[0] && port <= PC_NODE_HTTPS_RANGE[1]);
  let enabled = false;
  let mdnsRegistered = false;
  let startedAt: number | null = null;
  let stoppedAt: number | null = null;
  let portClosedAt: number | null = null;
  let mdnsUnregisteredAt: number | null = null;
  let lastStopStartAt: number | null = null;
  let lastUpnpTouched = false;

  function state(): CameraNodeState {
    const stopWithinDeadline =
      lastStopStartAt === null
        ? null
        : portClosedAt !== null && mdnsUnregisteredAt !== null
          ? Math.max(portClosedAt - lastStopStartAt, mdnsUnregisteredAt - lastStopStartAt) <= NODE_STOP_DEADLINE_MS
          : false;
    return {
      enabled,
      port: enabled ? port : null,
      mdnsRegistered,
      enabledBy: enabled ? "local-user" : null,
      startedAt,
      stoppedAt,
      portClosedAt,
      mdnsUnregisteredAt,
      stopWithinDeadline,
      upnpEnabled: false,
      natTraversal: "disabled",
    };
  }

  return {
    getState: state,
    enable(options: { byUser: boolean; at: number }): CameraNodeState {
      if (!options.byUser) {
        // 开机自启/后台自动开启一律拒绝，保持默认关闭
        return state();
      }
      if (enabled) return state();
      if (!validPort) throw new Error(`端口 ${port} 不在允许范围（HTTP ${PC_NODE_HTTP_RANGE[0]}-${PC_NODE_HTTP_RANGE[1]} / HTTPS ${PC_NODE_HTTPS_RANGE[0]}-${PC_NODE_HTTPS_RANGE[1]}）`);
      adapter.listen(port);
      adapter.registerMdns();
      enabled = true;
      mdnsRegistered = true;
      startedAt = options.at;
      stoppedAt = null;
      portClosedAt = null;
      mdnsUnregisteredAt = null;
      return state();
    },
    disable(at: number): CameraNodeState {
      if (!enabled) return state();
      lastStopStartAt = at;
      enabled = false;
      let firstError: unknown = null;
      try {
        adapter.stopListening();
      } catch (error) {
        firstError = error;
      } finally {
        portClosedAt = at;
      }
      try {
        adapter.unregisterMdns();
      } catch (error) {
        if (firstError === null) firstError = error;
      } finally {
        mdnsRegistered = false;
        mdnsUnregisteredAt = at;
      }
      stoppedAt = at;
      if (firstError !== null) throw firstError;
      return state();
    },
    /** 显式声明：本服务永不启用 UPnP/NAT 穿透。 */
    requestUpnpMapping(): false {
      lastUpnpTouched = false;
      return false;
    },
    hasTouchedUpnp(): boolean {
      return lastUpnpTouched;
    },
  };
}