/**
 * Tauri IPC 白名单（NFR-PCM-S6 / PRD §6.3）。
 *
 * 前端只允许通过 `invoke` 调用本清单内的 Rust 命令；不开放任意 shell、任意文件系统、
 * 任意网络访问能力（capabilities/default.json 仅含 core:default）。
 */

export const IPC_ALLOWLIST = [
  // 审计与启动指标
  "audit_append",
  "audit_list",
  "audit_export",
  "audit_store_info",
  "record_boot_metric",
  // 安全与凭据
  "capability_audit",
  "credential_provision",
  "credential_status",
  "credential_remove",
  "ai_key_store",
  "ai_key_status",
  "ai_key_read",
  "ai_key_remove",
  "verify_certificate_pin",
  // 统一监控配置与连接监控运行时
  "monitor_config",
  "connection_monitor_register",
  "connection_monitor_unregister",
  "connection_monitor_list",
  "connection_monitor_samples",
  "connection_monitor_logs",
  "connection_monitor_clear_logs",
  "connection_monitor_stats",
  "connection_monitor_manual_retry",
  "connection_monitor_report",
  // 本机 PC 摄像头（PCM-FR-18）
  "pc_camera_list",
  "pc_camera_status",
  "pc_camera_enable",
  "pc_camera_prewarm",
  "pc_camera_disable",
  "pc_camera_set_paused",
  "pc_camera_set_masked",
  "pc_camera_set_mirror",
  "pc_camera_set_zoom",
  "pc_camera_snapshot",
  // PC 摄像头节点服务（PCM-FR-18 / §5.1~5.7）
  "pc_camera_node_start",
  "pc_camera_node_stop",
  "pc_camera_node_status",
  "pc_camera_node_refresh_code",
  "pc_camera_node_clear_grants",
  "pc_camera_node_logs",
  // 发现与地址
  "discover_devices",
  "probe_manual_target",
  "validate_pairing_claim",
  "pause_precheck",
  // 真实设备（均经 Rust 侧证书 pin）
  "real_device_info",
  "real_device_pair",
  "real_device_status",
  "real_device_camera",
  "real_device_frame",
  "real_device_events",
  "real_device_thumbnail",
  "real_device_clip",
  "real_device_clip_cleanup",
  "real_device_remove",
  // 拉流与快照
  "mjpeg_endpoint",
  "real_device_stream_start",
  "real_device_stream_stop",
  "real_device_stream_active",
  "save_snapshot",
  // 通知、更新、自启、重连、传输
  "send_windows_notification",
  "online_update_install",
  "autostart_status",
  "set_autostart",
  "stream_backoff",
  "transport_policy",
] as const;

export type IpcCommand = (typeof IPC_ALLOWLIST)[number];

const allowSet: ReadonlySet<string> = new Set(IPC_ALLOWLIST);

const FORBIDDEN_TOKENS = ["shell", "fs_", "filesystem", "exec", "spawn", "open_url", "http_request", "socket"];

export function isAllowedIpcCommand(name: string): boolean {
  return allowSet.has(name);
}

export function assertAllowedIpcCommand(name: string): string {
  if (!isAllowedIpcCommand(name)) {
    throw new Error(`E_IPC_NOT_ALLOWED：命令 ${name} 不在 Tauri IPC 白名单内`);
  }
  for (const token of FORBIDDEN_TOKENS) {
    if (name.toLowerCase().includes(token)) {
      throw new Error(`E_IPC_FORBIDDEN：命令 ${name} 触犯禁止能力 ${token}`);
    }
  }
  return name;
}

/** 供安全页展示的白名单快照。 */
export function describeIpcAllowlist() {
  return {
    count: IPC_ALLOWLIST.length,
    commands: [...IPC_ALLOWLIST],
    forbiddenCapabilities: ["shell", "fs", "network", "process"],
  };
}