//! PC 端连接监控运行时（PRD v1.2 §6 / §7 PCM-FR-01~10 / NFR-PCM-01）。
//!
//! 与前端 `console/src/monitor/*` 及 `console/src/pcMonitor.ts` 共用同一组阈值：
//! - 2s 轮询、单设备串行、1500ms 超时、最多 4 台远端并发；
//! - 5 次失败或 15s 离线；2 次失败进入重连退避（500ms~8s，10 次后 30s 低频）；
//! - 样本环形缓冲 1800、日志环形缓冲 5000、60 格 uptime；
//! - 401 终态停连、TLS/指纹失败终态熔断、403 业务拒绝不改变连接状态。

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::monitor::{
    backoff_delay_ms, effective_probe_interval_ms, BACKOFF_MAX_MS, HEARTBEAT_ERROR_MS,
    HEARTBEAT_WARN_MS, JITTER_CONSECUTIVE, JITTER_RTT_MS, LOG_RING_SIZE, MAX_CONCURRENT_PROBES,
    MAX_MANAGED_DEVICES, OFFLINE_MISS, OFFLINE_MS, POLL_MS, PROBE_TIMEOUT_MS,
    RECONNECT_MAX_ATTEMPTS, RECONNECT_MISS, SAMPLE_RING_SIZE,
};

const UPTIME_CELLS: usize = 60;
const MAX_TRANSITIONS: usize = 10;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSample {
    pub t: u64,
    pub ok: bool,
    pub rtt_ms: Option<u64>,
    pub error_code: Option<String>,
    pub bitrate_kbps: Option<i32>,
    pub heartbeat_age_ms: Option<u64>,
    pub battery: Option<i32>,
    pub thermal: Option<i32>,
    pub viewers: Option<i32>,
    pub paused: bool,
    pub masked: bool,
    pub throttled: bool,
    pub stopped_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionLog {
    pub id: String,
    pub t: u64,
    pub device_id: String,
    pub level: String,
    pub category: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateTransition {
    pub t: u64,
    pub from: String,
    pub to: String,
    pub code: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceProbeStatus {
    pub device_id: String,
    pub state: String,
    pub quality: String,
    pub condition: String,
    pub last_ok_at: Option<u64>,
    pub last_attempt_at: Option<u64>,
    pub last_rtt_ms: Option<u64>,
    pub last_bitrate_kbps: Option<i32>,
    pub last_heartbeat_age_ms: Option<u64>,
    pub last_sample: Option<ConnectionSample>,
    pub consecutive_miss: u32,
    pub attempts: u32,
    pub next_retry_at: Option<u64>,
    pub retry_delay_ms: u64,
    pub low_frequency: bool,
    pub offline_since: Option<u64>,
    pub recovered_at: Option<u64>,
    pub last_offline_ms: u64,
    pub uptime: Vec<bool>,
    pub transitions: Vec<StateTransition>,
    pub local: bool,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorStats {
    pub registered: usize,
    pub active_probes: usize,
    pub max_concurrent_observed: usize,
    pub total_probes: u64,
    pub total_failures: u64,
    pub log_count: usize,
    pub degraded: bool,
    pub poll_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProbeObservation {
    pub now: u64,
    pub ok: bool,
    pub rtt_ms: Option<u64>,
    pub error_code: Option<String>,
    pub bitrate_kbps: Option<i32>,
    pub heartbeat_age_ms: Option<u64>,
    pub battery: Option<i32>,
    pub thermal: Option<i32>,
    pub viewers: Option<i32>,
    pub paused: bool,
    pub masked: bool,
    pub throttled: bool,
    pub stopped_reason: String,
    pub http_status: Option<u16>,
    pub mode: Option<String>,
    pub node_running: Option<bool>,
}

impl Default for ProbeObservation {
    fn default() -> Self {
        Self {
            now: now_ms(),
            ok: false,
            rtt_ms: None,
            error_code: None,
            bitrate_kbps: None,
            heartbeat_age_ms: None,
            battery: None,
            thermal: None,
            viewers: None,
            paused: false,
            masked: false,
            throttled: false,
            stopped_reason: "none".into(),
            http_status: None,
            mode: None,
            node_running: None,
        }
    }
}

#[derive(Debug)]
struct ManagedDevice {
    device_id: String,
    host: String,
    port: u16,
    local: bool,
    status: DeviceProbeStatus,
    samples: VecDeque<ConnectionSample>,
    jitter_streak: u32,
    jitter_active: bool,
    last_heartbeat_level: String,
    last_transition_at: u64,
    last_launch_at: u64,
    degraded_timeout_hits: VecDeque<bool>,
    recover_streak: u32,
    degraded: bool,
}

impl ManagedDevice {
    fn new(device_id: String, host: String, port: u16, local: bool, now: u64) -> Self {
        Self {
            device_id: device_id.clone(),
            host,
            port,
            local,
            status: DeviceProbeStatus {
                device_id,
                state: "connecting".into(),
                quality: "good".into(),
                condition: "normal".into(),
                last_ok_at: None,
                last_attempt_at: None,
                last_rtt_ms: None,
                last_bitrate_kbps: None,
                last_heartbeat_age_ms: None,
                last_sample: None,
                consecutive_miss: 0,
                attempts: 0,
                next_retry_at: None,
                retry_delay_ms: 0,
                low_frequency: false,
                offline_since: None,
                recovered_at: None,
                last_offline_ms: 0,
                uptime: Vec::new(),
                transitions: Vec::new(),
                local,
                host: String::new(),
                port,
            },
            samples: VecDeque::new(),
            jitter_streak: 0,
            jitter_active: false,
            last_heartbeat_level: "ok".into(),
            last_transition_at: now,
            last_launch_at: 0,
            degraded_timeout_hits: VecDeque::new(),
            recover_streak: 0,
            degraded: false,
        }
    }

    fn is_terminal(&self) -> bool {
        self.status.state == "auth_expired" || self.status.state == "insecure"
    }
}

struct RuntimeInner {
    devices: HashMap<String, ManagedDevice>,
    order: Vec<String>,
    logs: VecDeque<ConnectionLog>,
    in_flight: HashSet<String>,
    pending_started: HashMap<String, u64>,
    log_seq: u64,
    stats: RuntimeStatsState,
}

#[derive(Default)]
struct RuntimeStatsState {
    max_concurrent_observed: usize,
    total_probes: u64,
    total_failures: u64,
}

struct ProbeResultMessage {
    device_id: String,
    observation: ProbeObservation,
    elapsed_ms: u64,
}

#[derive(Clone)]
pub struct MonitorRuntime {
    inner: Arc<Mutex<RuntimeInner>>,
    stop: Arc<AtomicBool>,
    app: Option<AppHandle>,
}

impl Default for MonitorRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl MonitorRuntime {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(RuntimeInner {
                devices: HashMap::new(),
                order: Vec::new(),
                logs: VecDeque::new(),
                in_flight: HashSet::new(),
                pending_started: HashMap::new(),
                log_seq: 0,
                stats: RuntimeStatsState::default(),
            })),
            stop: Arc::new(AtomicBool::new(false)),
            app: None,
        }
    }

    pub fn with_app(app: AppHandle) -> Self {
        let runtime = Self {
            inner: Arc::new(Mutex::new(RuntimeInner {
                devices: HashMap::new(),
                order: Vec::new(),
                logs: VecDeque::new(),
                in_flight: HashSet::new(),
                pending_started: HashMap::new(),
                log_seq: 0,
                stats: RuntimeStatsState::default(),
            })),
            stop: Arc::new(AtomicBool::new(false)),
            app: Some(app.clone()),
        };
        runtime.spawn_worker(app);
        runtime
    }

    fn emit(&self, event: &str, payload: serde_json::Value) {
        if let Some(app) = &self.app {
            let _ = app.emit(event, payload);
        }
    }

    pub fn register(&self, device_id: String, host: String, port: u16, local: bool) -> Result<(), String> {
        if device_id.trim().is_empty() {
            return Err("设备 id 不能为空".into());
        }
        let now = now_ms();
        let mut inner = self.inner.lock().map_err(|_| "监控运行时锁失败")?;
        if !inner.devices.contains_key(&device_id) && inner.devices.len() >= MAX_MANAGED_DEVICES {
            return Err(format!("最多管理 {MAX_MANAGED_DEVICES} 台设备"));
        }
        let mut device = ManagedDevice::new(device_id.clone(), host.clone(), port, local, now);
        device.status.host = host;
        if let Some(existing) = inner.devices.get_mut(&device_id) {
            existing.host = device.host;
            existing.port = port;
            existing.local = local;
            existing.status.local = local;
            existing.status.host = device.status.host;
        } else {
            inner.order.push(device_id.clone());
            inner.devices.insert(device_id, device);
        }
        drop(inner);
        self.emit("monitor://update", serde_json::json!({ "event": "registered" }));
        Ok(())
    }

    pub fn unregister(&self, device_id: &str) -> bool {
        let mut inner = match self.inner.lock() {
            Ok(inner) => inner,
            Err(_) => return false,
        };
        let removed = inner.devices.remove(device_id).is_some();
        inner.order.retain(|id| id != device_id);
        inner.in_flight.remove(device_id);
        inner.pending_started.remove(device_id);
        removed
    }

    pub fn list(&self) -> Vec<DeviceProbeStatus> {
        let Ok(inner) = self.inner.lock() else {
            return Vec::new();
        };
        inner
            .order
            .iter()
            .filter_map(|id| inner.devices.get(id))
            .map(|device| device.status.clone())
            .collect()
    }

    pub fn samples(&self, device_id: &str, limit: Option<usize>) -> Vec<ConnectionSample> {
        let Ok(inner) = self.inner.lock() else {
            return Vec::new();
        };
        let Some(device) = inner.devices.get(device_id) else {
            return Vec::new();
        };
        let limit = limit.unwrap_or(SAMPLE_RING_SIZE).min(SAMPLE_RING_SIZE);
        let len = device.samples.len();
        device.samples.iter().skip(len.saturating_sub(limit)).cloned().collect()
    }

    pub fn logs(
        &self,
        device_id: Option<&str>,
        level: Option<&str>,
        category: Option<&str>,
        keyword: Option<&str>,
        limit: Option<usize>,
    ) -> Vec<ConnectionLog> {
        let Ok(inner) = self.inner.lock() else {
            return Vec::new();
        };
        let keyword = keyword.map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty());
        let limit = limit.unwrap_or(LOG_RING_SIZE).min(LOG_RING_SIZE);
        let mut out: Vec<ConnectionLog> = inner
            .logs
            .iter()
            .filter(|entry| {
                if let Some(device_id) = device_id {
                    if !device_id.is_empty() && entry.device_id != device_id {
                        return false;
                    }
                }
                if let Some(level) = level {
                    if !level.is_empty() && !level.eq_ignore_ascii_case("ALL") && entry.level != level {
                        return false;
                    }
                }
                if let Some(category) = category {
                    if !category.is_empty() && entry.category != category {
                        return false;
                    }
                }
                if let Some(keyword) = &keyword {
                    let hay = format!("{} {}", entry.message, entry.code).to_lowercase();
                    if !hay.contains(keyword) {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();
        if out.len() > limit {
            out = out.split_off(out.len() - limit);
        }
        out
    }

    pub fn clear_logs(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.logs.clear();
        }
    }

    pub fn manual_retry(&self, device_id: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "监控运行时锁失败")?;
        let Some(device) = inner.devices.get_mut(device_id) else {
            return Err(format!("设备未注册：{device_id}"));
        };
        let now = now_ms();
        device.status.next_retry_at = Some(now);
        push_log_locked(
            &mut inner,
            &format!("{device_id}:manual"),
            LogInput::new(device_id, now, "INFO", "STATE", "E_MANUAL_RETRY", "手动立即重试"),
        );
        drop(inner);
        self.emit("monitor://update", serde_json::json!({ "event": "manual_retry", "deviceId": device_id }));
        Ok(())
    }

    pub fn stats(&self) -> MonitorStats {
        let Ok(inner) = self.inner.lock() else {
            return MonitorStats {
                registered: 0,
                active_probes: 0,
                max_concurrent_observed: 0,
                total_probes: 0,
                total_failures: 0,
                log_count: 0,
                degraded: false,
                poll_ms: POLL_MS,
            };
        };
        let degraded = inner.devices.values().any(|device| device.degraded);
        MonitorStats {
            registered: inner.devices.len(),
            active_probes: inner.in_flight.len(),
            max_concurrent_observed: inner.stats.max_concurrent_observed,
            total_probes: inner.stats.total_probes,
            total_failures: inner.stats.total_failures,
            log_count: inner.logs.len(),
            degraded,
            poll_ms: effective_probe_interval_ms(degraded),
        }
    }

    /// 注入一次探测结果（本机 PC 摄像头、测试或外部采集器使用）。
    pub fn report(&self, device_id: &str, observation: ProbeObservation) -> Result<DeviceProbeStatus, String> {
        let mut inner = self.inner.lock().map_err(|_| "监控运行时锁失败")?;
        let status = apply_observation(&mut inner, device_id, observation)?;
        drop(inner);
        self.emit(
            "monitor://update",
            serde_json::json!({ "event": "sample", "deviceId": device_id, "state": status.state }),
        );
        Ok(status)
    }

    fn spawn_worker(&self, app: AppHandle) {
        let inner = self.inner.clone();
        let stop = self.stop.clone();
        let runtime_for_emit = self.clone();
        std::thread::Builder::new()
            .name("quietsentry-connection-monitor".into())
            .spawn(move || {
                let (tx, rx) = flume::unbounded::<ProbeResultMessage>();
                while !stop.load(Ordering::Relaxed) {
                    let now = now_ms();
                    let mut launch_jobs: Vec<(String, String, u16)> = Vec::new();
                    {
                        let mut guard = match inner.lock() {
                            Ok(guard) => guard,
                            Err(_) => break,
                        };
                        // 1) 超时判定：探测 1500ms 未返回按 timeout 记录一次，但保留 in_flight 直到 worker 返回，保证单设备串行。
                        let timed_out: Vec<String> = guard
                            .pending_started
                            .iter()
                            .filter(|(_, started)| now.saturating_sub(**started) >= PROBE_TIMEOUT_MS)
                            .map(|(id, _)| id.clone())
                            .collect();
                        for device_id in timed_out {
                            guard.pending_started.remove(&device_id);
                            let _ = apply_observation(
                                &mut guard,
                                &device_id,
                                ProbeObservation {
                                    now,
                                    ok: false,
                                    error_code: Some("E_TIMEOUT".into()),
                                    ..Default::default()
                                },
                            );
                        }

                        // 2) 计算到期设备，遵守远端 4 并发与本机通道不占名额。
                        let degraded = guard.devices.values().any(|d| d.degraded);
                        let poll = effective_probe_interval_ms(degraded);
                        let mut candidates: Vec<ManagedDeviceSnapshot> = guard
                            .order
                            .iter()
                            .filter_map(|id| guard.devices.get(id))
                            .filter(|device| !device.local && !device.is_terminal() && !guard.in_flight.contains(&device.device_id))
                            .map(|device| ManagedDeviceSnapshot {
                                device_id: device.device_id.clone(),
                                host: device.host.clone(),
                                port: device.port,
                                next_due: device
                                    .status
                                    .next_retry_at
                                    .map(|retry| retry.max(device.last_launch_at.saturating_add(poll)))
                                    .unwrap_or(device.last_launch_at.saturating_add(poll)),
                            })
                            .collect();
                        candidates.sort_by_key(|item| item.next_due);
                        let mut active_remote = guard.in_flight.len();
                        for item in candidates {
                            if active_remote >= MAX_CONCURRENT_PROBES {
                                break;
                            }
                            if now < item.next_due {
                                continue;
                            }
                            if let Some(device) = guard.devices.get_mut(&item.device_id) {
                                device.last_launch_at = now;
                                device.status.next_retry_at = None;
                            }
                            guard.in_flight.insert(item.device_id.clone());
                            guard.pending_started.insert(item.device_id.clone(), now);
                            active_remote += 1;
                            launch_jobs.push((item.device_id, item.host, item.port));
                        }
                        guard.stats.max_concurrent_observed =
                            guard.stats.max_concurrent_observed.max(guard.in_flight.len());
                    }

                    for (device_id, host, port) in launch_jobs {
                        let tx = tx.clone();
                        std::thread::spawn(move || {
                            let started = now_ms();
                            let observation = match crate::real_device::probe_status_once(host, port) {
                                Ok(status) => status_to_observation(&status, now_ms()),
                                Err(error) => error_to_observation(&error, now_ms()),
                            };
                            let elapsed_ms = now_ms().saturating_sub(started);
                            let _ = tx.send(ProbeResultMessage {
                                device_id,
                                observation,
                                elapsed_ms,
                            });
                        });
                    }

                    // 3) 收集已完成探测。
                    while let Ok(message) = rx.try_recv() {
                        if let Ok(mut guard) = inner.lock() {
                            guard.in_flight.remove(&message.device_id);
                            guard.pending_started.remove(&message.device_id);
                            guard.stats.total_probes = guard.stats.total_probes.saturating_add(1);
                            if !message.observation.ok {
                                guard.stats.total_failures = guard.stats.total_failures.saturating_add(1);
                            }
                            if let Some(device) = guard.devices.get_mut(&message.device_id) {
                                if message.elapsed_ms > PROBE_TIMEOUT_MS && message.observation.ok {
                                    device.degraded_timeout_hits.push_back(true);
                                } else {
                                    device.degraded_timeout_hits.push_back(false);
                                }
                                while device.degraded_timeout_hits.len() > 5 {
                                    device.degraded_timeout_hits.pop_front();
                                }
                                update_degrade_state(device);
                            }
                            // 真实 HTTP 探测的耗时即本次 RTT：探测线程已算出 elapsed_ms，
                            // 这里回填进观测值，否则真实设备路径的 last_rtt_ms / 样本 rttMs 恒为 null，
                            // 抖动判定（>150ms 连续 3 次）永远不会触发。
                            let observation = with_measured_rtt(message.observation, message.elapsed_ms);
                            let _ = apply_observation(&mut guard, &message.device_id, observation);
                        }
                        runtime_for_emit.emit("monitor://update", serde_json::json!({ "event": "probe" }));
                    }

                    // 4) 本机/心跳定时检查：只为心跳阈值写日志，不消耗远端并发。
                    if let Ok(mut guard) = inner.lock() {
                        let ids: Vec<String> = guard.devices.keys().cloned().collect();
                        for device_id in ids {
                            check_heartbeat_locked(&mut guard, &device_id, now);
                        }
                    }

                    std::thread::sleep(Duration::from_millis(150));
                }
                let _ = app.emit("monitor://update", serde_json::json!({ "event": "stopped" }));
            })
            .ok();
    }
}

impl Drop for MonitorRuntime {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

struct ManagedDeviceSnapshot {
    device_id: String,
    host: String,
    port: u16,
    next_due: u64,
}

struct LogInput<'a> {
    device_id: &'a str,
    t: u64,
    level: &'a str,
    category: &'a str,
    code: &'a str,
    message: &'a str,
}

impl<'a> LogInput<'a> {
    fn new(device_id: &'a str, t: u64, level: &'a str, category: &'a str, code: &'a str, message: &'a str) -> Self {
        Self { device_id, t, level, category, code, message }
    }
}

fn push_log_locked(inner: &mut RuntimeInner, _source: &str, input: LogInput<'_>) {
    inner.log_seq += 1;
    let entry = ConnectionLog {
        id: format!("log-{}-{}", input.t, inner.log_seq),
        t: input.t,
        device_id: input.device_id.to_string(),
        level: input.level.to_string(),
        category: input.category.to_string(),
        code: input.code.to_string(),
        message: input.message.to_string(),
    };
    inner.logs.push_back(entry);
    while inner.logs.len() > LOG_RING_SIZE {
        inner.logs.pop_front();
    }
}

fn update_degrade_state(device: &mut ManagedDevice) {
    let hits = device.degraded_timeout_hits.iter().filter(|v| **v).count();
    if !device.degraded && device.degraded_timeout_hits.len() >= 5 && hits >= 2 {
        device.degraded = true;
    } else if device.degraded {
        if device.status.state == "online" {
            device.recover_streak += 1;
            if device.recover_streak >= 10 {
                device.degraded = false;
                device.recover_streak = 0;
                device.degraded_timeout_hits.clear();
            }
        } else {
            device.recover_streak = 0;
        }
    }
}

fn check_heartbeat_locked(inner: &mut RuntimeInner, device_id: &str, now: u64) {
    let (age, level, state) = match inner.devices.get(device_id) {
        Some(device) => (
            device.status.last_heartbeat_age_ms,
            device.last_heartbeat_level.clone(),
            device.status.state.clone(),
        ),
        None => return,
    };
    if state != "online" && state != "paused" && state != "masked" {
        return;
    }
    let Some(age) = age else { return };
    let next = if age >= HEARTBEAT_ERROR_MS {
        "error"
    } else if age >= HEARTBEAT_WARN_MS {
        "warn"
    } else {
        "ok"
    };
    if next == level {
        return;
    }
    if let Some(device) = inner.devices.get_mut(device_id) {
        device.last_heartbeat_level = next.to_string();
    }
    let (level_str, code, message) = if next == "warn" {
        ("WARN", "E_HEARTBEAT_STALE", format!("链路可达但采集心跳已 {} 秒未刷新", age / 1000))
    } else if next == "error" {
        ("ERROR", "E_HEARTBEAT_STALE", format!("采集心跳已 {} 秒未刷新，疑似中断", age / 1000))
    } else {
        ("INFO", "E_HEARTBEAT_OK", "采集心跳恢复正常".to_string())
    };
    push_log_locked(inner, device_id, LogInput::new(device_id, now, level_str, "HEARTBEAT", code, &message));
}

fn status_to_observation(status: &crate::real_device::DeviceStatus, now: u64) -> ProbeObservation {
    let heartbeat_age_ms = if status.heartbeat_at > 0 {
        let heartbeat_ms = if status.heartbeat_at > 10_000_000_000 {
            status.heartbeat_at as u64
        } else {
            status.heartbeat_at as u64 * 1000
        };
        Some(now.saturating_sub(heartbeat_ms))
    } else {
        None
    };
    ProbeObservation {
        now,
        ok: true,
        rtt_ms: None,
        error_code: None,
        bitrate_kbps: if status.bitrate_kbps > 0 { Some(status.bitrate_kbps) } else { None },
        heartbeat_age_ms,
        battery: Some(status.battery),
        thermal: Some(status.thermal),
        viewers: Some(status.watching),
        paused: status.paused,
        masked: status.masked,
        throttled: status.throttled,
        stopped_reason: status.stopped_reason.clone(),
        http_status: Some(200),
        mode: Some(status.mode.clone()),
        node_running: None,
    }
}

/// 把真实探测线程测得的耗时回填为 RTT（仅在成功观测且尚未携带 RTT 时）。
/// 单独的 `report()` 注入（如 PC 摄像头节点或测试）自带 rtt_ms，不会被覆盖。
fn with_measured_rtt(mut observation: ProbeObservation, elapsed_ms: u64) -> ProbeObservation {
    if observation.ok && observation.rtt_ms.is_none() {
        observation.rtt_ms = Some(elapsed_ms);
    }
    observation
}

fn error_to_observation(error: &str, now: u64) -> ProbeObservation {
    let lower = error.to_lowercase();
    let (code, http_status) = if lower.contains("401") || lower.contains("unauthorized") {
        ("E_AUTH_EXPIRED", Some(401))
    } else if lower.contains("fingerprint") || lower.contains("pinnedpubkey") || lower.contains("证书") {
        ("E_FINGERPRINT_MISMATCH", None)
    } else if lower.contains("403") || lower.contains("forbidden") || lower.contains("owner_required") {
        ("E_PERMISSION_DENIED", Some(403))
    } else if lower.contains("timeout") || lower.contains("超时") {
        ("E_TIMEOUT", None)
    } else {
        ("E_PROBE_ERROR", None)
    };
    ProbeObservation {
        now,
        ok: false,
        rtt_ms: None,
        error_code: Some(code.into()),
        http_status,
        ..Default::default()
    }
}

fn condition_for(device: &ManagedDevice, observation: &ProbeObservation) -> String {
    if observation.paused {
        return "paused".into();
    }
    if observation.masked {
        return "masked".into();
    }
    let reason = observation.stopped_reason.to_lowercase();
    if reason == "heat_stop" {
        return "heat_stop".into();
    }
    if reason == "low_battery_stop" {
        return "low_battery_stop".into();
    }
    if reason == "time_limit" {
        return "time_limit".into();
    }
    if observation.node_running == Some(false) {
        return "node_stopped".into();
    }
    if observation.heartbeat_age_ms.unwrap_or(0) > HEARTBEAT_WARN_MS
        && !(reason != "none" && observation.mode.as_deref() == Some("idle"))
    {
        return "collect_stale".into();
    }
    if observation.throttled {
        return "throttled".into();
    }
    if observation.mode.as_deref() == Some("record_only") {
        return "record_only".into();
    }
    let _ = device;
    "normal".into()
}

fn transition_locked(inner: &mut RuntimeInner, device_id: &str, to: &str, code: &str, message: &str, now: u64) {
    let changed = {
        let Some(device) = inner.devices.get_mut(device_id) else { return };
        if device.status.state == to {
            false
        } else {
            let from = device.status.state.clone();
            let duration_ms = now.saturating_sub(device.last_transition_at);
            device.status.transitions.insert(
                0,
                StateTransition { t: now, from, to: to.to_string(), code: code.to_string(), duration_ms },
            );
            device.status.transitions.truncate(MAX_TRANSITIONS);
            device.status.state = to.to_string();
            device.last_transition_at = now;
            true
        }
    };
    if !changed {
        return;
    }
    let level = match to {
        "offline" | "auth_expired" | "error" | "insecure" => "ERROR",
        "online" => "INFO",
        _ => "WARN",
    };
    push_log_locked(inner, device_id, LogInput::new(device_id, now, level, "STATE", code, message));
}

fn apply_observation(inner: &mut RuntimeInner, device_id: &str, observation: ProbeObservation) -> Result<DeviceProbeStatus, String> {
    if !inner.devices.contains_key(device_id) {
        return Err(format!("设备未注册：{device_id}"));
    }
    let now = observation.now;
    let sample = ConnectionSample {
        t: now,
        ok: observation.ok,
        rtt_ms: if observation.ok { observation.rtt_ms } else { None },
        error_code: if observation.ok {
            None
        } else {
            Some(observation.error_code.clone().unwrap_or_else(|| "E_TIMEOUT".into()))
        },
        bitrate_kbps: if observation.ok { observation.bitrate_kbps } else { None },
        heartbeat_age_ms: if observation.ok {
            observation.heartbeat_age_ms
        } else {
            inner.devices.get(device_id).and_then(|d| d.status.last_heartbeat_age_ms)
        },
        battery: observation.battery,
        thermal: observation.thermal,
        viewers: observation.viewers,
        paused: observation.paused,
        masked: observation.masked,
        throttled: observation.throttled,
        stopped_reason: observation.stopped_reason.clone(),
    };

    {
        let Some(device) = inner.devices.get_mut(device_id) else {
            return Err(format!("设备未注册：{device_id}"));
        };
        device.samples.push_back(sample.clone());
        while device.samples.len() > SAMPLE_RING_SIZE {
            device.samples.pop_front();
        }
        device.status.last_attempt_at = Some(now);
        device.status.last_sample = Some(sample.clone());
        device.status.condition = condition_for(device, &observation);
    }

    let code = sample.error_code.clone().unwrap_or_default();
    let forbidden = observation.http_status == Some(403)
        || code == "E_PERMISSION_DENIED"
        || code == "E_TOO_MANY_REQUESTS"
        || code == "E_CONFLICT";
    if forbidden {
        push_log_locked(
            inner,
            device_id,
            LogInput::new(device_id, now, "WARN", "AUTH", &code, "设备返回 403 业务拒绝，不改变连接状态也不自动重试"),
        );
        return Ok(inner.devices.get(device_id).unwrap().status.clone());
    }

    if code == "E_FINGERPRINT_MISMATCH" {
        transition_locked(inner, device_id, "insecure", "E_FINGERPRINT_MISMATCH", "证书指纹不一致，已停止连接，请核对指纹后手动处理", now);
        if let Some(device) = inner.devices.get_mut(device_id) {
            device.status.next_retry_at = None;
            append_uptime(device, false);
        }
        return Ok(inner.devices.get(device_id).unwrap().status.clone());
    }

    if observation.http_status == Some(401) || code == "E_AUTH_EXPIRED" {
        if let Some(device) = inner.devices.get_mut(device_id) {
            device.status.consecutive_miss += 1;
            append_uptime(device, false);
        }
        transition_locked(inner, device_id, "auth_expired", "E_AUTH_EXPIRED", "授权过期（HTTP 401），停止自动重连，请重新配对", now);
        if let Some(device) = inner.devices.get_mut(device_id) {
            device.status.next_retry_at = None;
        }
        return Ok(inner.devices.get(device_id).unwrap().status.clone());
    }

    if observation.ok {
        let (was_offline, was_reconnecting, downtime) = {
            let device = inner.devices.get(device_id).unwrap();
            (
                device.status.state == "offline",
                device.status.state == "reconnecting" || device.status.state == "connecting",
                device.status.offline_since.map(|s| now.saturating_sub(s)).unwrap_or(0),
            )
        };
        let heartbeat_warn = observation.heartbeat_age_ms.unwrap_or(0) > HEARTBEAT_ERROR_MS;
        let jitter_started = {
            let device = inner.devices.get_mut(device_id).unwrap();
            append_uptime(device, true);
            device.status.last_ok_at = Some(now);
            device.status.consecutive_miss = 0;
            device.status.attempts = 0;
            device.status.low_frequency = false;
            device.status.next_retry_at = None;
            device.status.retry_delay_ms = 0;
            device.status.offline_since = None;
            device.status.last_rtt_ms = sample.rtt_ms;
            device.status.last_bitrate_kbps = sample.bitrate_kbps;
            device.status.last_heartbeat_age_ms = sample.heartbeat_age_ms;
            let jitter_rtt = sample.rtt_ms.map(|v| v > JITTER_RTT_MS).unwrap_or(false);
            device.jitter_streak = if jitter_rtt { device.jitter_streak + 1 } else { 0 };
            let jitter = device.jitter_streak >= JITTER_CONSECUTIVE as u32;
            let started = jitter && !device.jitter_active;
            device.jitter_active = jitter;
            started
        };
        if jitter_started {
            push_log_locked(
                inner,
                device_id,
                LogInput::new(device_id, now, "WARN", "HEARTBEAT", "E_LINK_JITTER", "链路出现波动：连续 3 次延迟超过 150 ms"),
            );
        }
        if heartbeat_warn {
            push_log_locked(
                inner,
                device_id,
                LogInput::new(device_id, now, "ERROR", "HEARTBEAT", "E_HEARTBEAT_STALE", "采集心跳已超过 180 秒未刷新，疑似中断"),
            );
        }
        if was_offline || was_reconnecting {
            if let Some(device) = inner.devices.get_mut(device_id) {
                device.status.recovered_at = Some(now);
                device.status.last_offline_ms = downtime;
            }
            push_log_locked(
                inner,
                device_id,
                LogInput::new(device_id, now, "INFO", "STATE", "E_RECOVERED", &format!("连接已恢复，本次离线 {} 秒", downtime / 1000)),
            );
        }
        if observation.paused {
            transition_locked(inner, device_id, "paused", "E_COND_PAUSED", "设备已被 Owner 暂停采集，恢复需在设备端本机确认", now);
        } else if observation.masked {
            transition_locked(inner, device_id, "masked", "E_COND_MASKED", "设备处于隐私遮罩状态，输出画面已整幅涂黑（黑帧），链路探测仍正常", now);
        } else {
            transition_locked(inner, device_id, "online", "E_PROBE_OK", "链路探测成功，设备在线", now);
        }
        if let Some(device) = inner.devices.get_mut(device_id) {
            device.status.quality = if device.jitter_active { "jitter".into() } else { "good".into() };
        }
        return Ok(inner.devices.get(device_id).unwrap().status.clone());
    }

    // 网络类失败
    let should_offline;
    {
        let device = inner.devices.get_mut(device_id).unwrap();
        append_uptime(device, false);
        device.status.consecutive_miss += 1;
        if device.status.offline_since.is_none() {
            device.status.offline_since = Some(now);
        }
        let since = device.status.offline_since.unwrap_or(now);
        should_offline = device.status.consecutive_miss >= OFFLINE_MISS as u32 || now.saturating_sub(since) >= OFFLINE_MS;
    }
    if should_offline {
        transition_locked(inner, device_id, "offline", "E_DEVICE_OFFLINE", "设备已离线：连续 5 次探测失败或离线已超过 15 秒", now);
    } else if inner.devices.get(device_id).map(|d| d.status.consecutive_miss >= RECONNECT_MISS as u32).unwrap_or(false) {
        transition_locked(inner, device_id, "reconnecting", "E_RECONNECT_ATTEMPT", "连续探测失败，进入重连退避", now);
    }
    let (attempt, delay, entered_low_freq) = {
        let device = inner.devices.get_mut(device_id).unwrap();
        device.status.attempts = device.status.attempts.saturating_add(1);
        let attempt = device.status.attempts as usize;
        let (delay, entered_low_freq) = if attempt >= RECONNECT_MAX_ATTEMPTS {
            let entered = !device.status.low_frequency;
            device.status.low_frequency = true;
            (crate::monitor::LOW_FREQ_RECONNECT_MS, entered)
        } else {
            (backoff_delay_ms(attempt.saturating_sub(1)), false)
        };
        device.status.retry_delay_ms = delay.min(BACKOFF_MAX_MS.max(crate::monitor::LOW_FREQ_RECONNECT_MS));
        device.status.next_retry_at = Some(now.saturating_add(device.status.retry_delay_ms));
        (attempt, device.status.retry_delay_ms, entered_low_freq)
    };
    if entered_low_freq {
        push_log_locked(
            inner,
            device_id,
            LogInput::new(device_id, now, "WARN", "STATE", "E_LOW_FREQ", "自动重试已满 10 次，改为每 30 秒低频探测"),
        );
    }
    push_log_locked(
        inner,
        device_id,
        LogInput::new(
            device_id,
            now,
            "WARN",
            "STATE",
            "E_RECONNECT_ATTEMPT",
            &format!("连接中断，正在第 {attempt} 次重连（{} 秒后重试）", delay as f64 / 1000.0),
        ),
    );
    Ok(inner.devices.get(device_id).unwrap().status.clone())
}

fn append_uptime(device: &mut ManagedDevice, ok: bool) {
    device.status.uptime.push(ok);
    if device.status.uptime.len() > UPTIME_CELLS {
        let drain = device.status.uptime.len() - UPTIME_CELLS;
        device.status.uptime.drain(0..drain);
    }
}

#[tauri::command]
pub fn connection_monitor_register(
    runtime: tauri::State<'_, MonitorRuntime>,
    device_id: String,
    host: String,
    port: u16,
    local: Option<bool>,
) -> Result<(), String> {
    runtime.register(device_id, host, port, local.unwrap_or(false))
}

#[tauri::command]
pub fn connection_monitor_unregister(runtime: tauri::State<'_, MonitorRuntime>, device_id: String) -> bool {
    runtime.unregister(&device_id)
}

#[tauri::command]
pub fn connection_monitor_list(runtime: tauri::State<'_, MonitorRuntime>) -> Vec<DeviceProbeStatus> {
    runtime.list()
}

#[tauri::command]
pub fn connection_monitor_samples(
    runtime: tauri::State<'_, MonitorRuntime>,
    device_id: String,
    limit: Option<usize>,
) -> Vec<ConnectionSample> {
    runtime.samples(&device_id, limit)
}

#[tauri::command]
pub fn connection_monitor_logs(
    runtime: tauri::State<'_, MonitorRuntime>,
    device_id: Option<String>,
    level: Option<String>,
    category: Option<String>,
    keyword: Option<String>,
    limit: Option<usize>,
) -> Vec<ConnectionLog> {
    runtime.logs(
        device_id.as_deref(),
        level.as_deref(),
        category.as_deref(),
        keyword.as_deref(),
        limit,
    )
}

#[tauri::command]
pub fn connection_monitor_clear_logs(runtime: tauri::State<'_, MonitorRuntime>) {
    runtime.clear_logs();
}

#[tauri::command]
pub fn connection_monitor_stats(runtime: tauri::State<'_, MonitorRuntime>) -> MonitorStats {
    runtime.stats()
}

#[tauri::command]
pub fn connection_monitor_manual_retry(runtime: tauri::State<'_, MonitorRuntime>, device_id: String) -> Result<(), String> {
    runtime.manual_retry(&device_id)
}

#[tauri::command]
pub fn connection_monitor_report(
    runtime: tauri::State<'_, MonitorRuntime>,
    device_id: String,
    sample: ProbeObservation,
) -> Result<DeviceProbeStatus, String> {
    runtime.report(&device_id, sample)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime_with_device() -> MonitorRuntime {
        let runtime = MonitorRuntime::new();
        runtime.register("dev-1".into(), "192.168.1.20".into(), 8443, false).unwrap();
        runtime
    }

    #[test]
    fn measured_elapsed_rtt_is_attached_to_successful_probe_observation() {
        let ok = ProbeObservation { ok: true, rtt_ms: None, ..Default::default() };
        assert_eq!(with_measured_rtt(ok, 37).rtt_ms, Some(37));
        let existing = ProbeObservation { ok: true, rtt_ms: Some(12), ..Default::default() };
        assert_eq!(with_measured_rtt(existing, 37).rtt_ms, Some(12));
        let failed = ProbeObservation { ok: false, error_code: Some("E_TIMEOUT".into()), ..Default::default() };
        assert_eq!(with_measured_rtt(failed, 37).rtt_ms, None);
    }

    #[test]
    fn rings_are_bounded_and_offline_thresholds_match_prd() {
        let runtime = runtime_with_device();
        let mut last = runtime.report("dev-1", ProbeObservation { now: 1000, ok: true, rtt_ms: Some(20), ..Default::default() }).unwrap();
        assert_eq!(last.state, "online");
        for i in 0..5 {
            last = runtime
                .report(
                    "dev-1",
                    ProbeObservation { now: 2000 + i * 100, ok: false, error_code: Some("E_TIMEOUT".into()), ..Default::default() },
                )
                .unwrap();
        }
        assert_eq!(last.state, "offline");
        assert_eq!(last.consecutive_miss, 5);
        assert_eq!(last.uptime.len(), 6);
        let logs = runtime.logs(Some("dev-1"), None, None, None, None);
        assert!(logs.iter().any(|entry| entry.code == "E_DEVICE_OFFLINE"));
    }

    #[test]
    fn auth_and_fingerprint_are_terminal_but_403_does_not_change_state() {
        let runtime = runtime_with_device();
        runtime.report("dev-1", ProbeObservation { now: 1000, ok: true, rtt_ms: Some(15), ..Default::default() }).unwrap();
        let forbidden = runtime
            .report(
                "dev-1",
                ProbeObservation { now: 2000, ok: false, http_status: Some(403), error_code: Some("E_PERMISSION_DENIED".into()), ..Default::default() },
            )
            .unwrap();
        assert_eq!(forbidden.state, "online");
        let auth = runtime
            .report(
                "dev-1",
                ProbeObservation { now: 3000, ok: false, http_status: Some(401), error_code: Some("E_AUTH_EXPIRED".into()), ..Default::default() },
            )
            .unwrap();
        assert_eq!(auth.state, "auth_expired");
        assert!(auth.next_retry_at.is_none());
    }

    #[test]
    fn backoff_switches_to_low_frequency_after_ten_attempts() {
        let runtime = runtime_with_device();
        let mut last = None;
        for i in 0..10 {
            last = Some(
                runtime
                    .report(
                        "dev-1",
                        ProbeObservation { now: 1000 + i * 1000, ok: false, error_code: Some("E_TIMEOUT".into()), ..Default::default() },
                    )
                    .unwrap(),
            );
        }
        let status = last.unwrap();
        assert!(status.low_frequency);
        assert_eq!(status.retry_delay_ms, 30_000);
    }

    #[test]
    fn samples_and_logs_respect_ring_limits() {
        let runtime = runtime_with_device();
        for i in 0..SAMPLE_RING_SIZE + 20 {
            runtime
                .report("dev-1", ProbeObservation { now: 1000 + i as u64, ok: true, rtt_ms: Some(10), ..Default::default() })
                .ok();
        }
        assert_eq!(runtime.samples("dev-1", None).len(), SAMPLE_RING_SIZE);
    }

    #[test]
    fn max_managed_devices_is_enforced() {
        let runtime = MonitorRuntime::new();
        for i in 0..MAX_MANAGED_DEVICES {
            runtime.register(format!("dev-{i}"), format!("10.0.0.{i}"), 8443, false).unwrap();
        }
        assert!(runtime.register("dev-over".into(), "10.0.0.99".into(), 8443, false).is_err());
    }
}