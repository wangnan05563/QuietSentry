#![allow(dead_code)]
//! PC 端监控统一探测与退让配置（PRD v1.2 §11.4 / NFR-PCM-01 / NFR-PCM-13）。
//! 与前端 `console/src/monitor/config.ts` 保持同值，禁止各处再硬编码魔数。

use serde::Serialize;

pub const POLL_MS: u64 = 2000;
pub const PROBE_TIMEOUT_MS: u64 = 1500;
pub const MAX_CONCURRENT_PROBES: usize = 4;
pub const MAX_MANAGED_DEVICES: usize = 5;

pub const JITTER_RTT_MS: u64 = 150;
pub const JITTER_CONSECUTIVE: usize = 3;

pub const RECONNECT_MISS: usize = 2;
pub const OFFLINE_MS: u64 = 15_000;
pub const OFFLINE_MISS: usize = 5;

pub const STALE_PROBE_MS: u64 = 30_000;
pub const HEARTBEAT_WARN_MS: u64 = 60_000;
pub const HEARTBEAT_ERROR_MS: u64 = 180_000;

pub const RECONNECT_MAX_ATTEMPTS: usize = 10;
pub const BACKOFF_BASE_MS: u64 = 500;
pub const BACKOFF_MAX_MS: u64 = 8000;
pub const LOW_FREQ_RECONNECT_MS: u64 = 30_000;

pub const DEGRADE_INTERVAL_MS: u64 = 3000;
pub const DEGRADE_WINDOW: usize = 5;
pub const DEGRADE_TIMEOUT_HITS: usize = 2;
pub const RECOVER_SUCCESS_STREAK: usize = 10;

pub const SAMPLE_RING_SIZE: usize = 1800;
pub const LOG_RING_SIZE: usize = 5000;

/// PC 摄像头（PCM-FR-18）：640x480@≤15fps，数字变焦 1.0–4.0，P0 不采音频。
pub const CAM_WIDTH: u32 = 640;
pub const CAM_HEIGHT: u32 = 480;
pub const CAM_PREVIEW_FPS: u32 = 15;
pub const CAM_ZOOM_MIN: f32 = 1.0;
pub const CAM_ZOOM_MAX: f32 = 4.0;
pub const CAM_MAIN: &str = "640x480";
pub const CAM_SUB: &str = "320x240";
pub const CAM_MAX_VIEWERS: usize = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbePolicy {
    pub poll_ms: u64,
    pub probe_timeout_ms: u64,
    pub max_concurrent_probes: usize,
    pub max_managed_devices: usize,
    pub offline_ms: u64,
    pub offline_miss: usize,
    pub backoff_base_ms: u64,
    pub backoff_max_ms: u64,
    pub reconnect_max_attempts: usize,
    pub low_freq_reconnect_ms: u64,
    pub degrade_interval_ms: u64,
    pub degrade_window: usize,
    pub degrade_timeout_hits: usize,
    pub recover_success_streak: usize,
    pub stale_probe_ms: u64,
    pub heartbeat_warn_ms: u64,
    pub heartbeat_error_ms: u64,
}

pub fn default_probe_policy() -> ProbePolicy {
    ProbePolicy {
        poll_ms: POLL_MS,
        probe_timeout_ms: PROBE_TIMEOUT_MS,
        max_concurrent_probes: MAX_CONCURRENT_PROBES,
        max_managed_devices: MAX_MANAGED_DEVICES,
        offline_ms: OFFLINE_MS,
        offline_miss: OFFLINE_MISS,
        backoff_base_ms: BACKOFF_BASE_MS,
        backoff_max_ms: BACKOFF_MAX_MS,
        reconnect_max_attempts: RECONNECT_MAX_ATTEMPTS,
        low_freq_reconnect_ms: LOW_FREQ_RECONNECT_MS,
        degrade_interval_ms: DEGRADE_INTERVAL_MS,
        degrade_window: DEGRADE_WINDOW,
        degrade_timeout_hits: DEGRADE_TIMEOUT_HITS,
        recover_success_streak: RECOVER_SUCCESS_STREAK,
        stale_probe_ms: STALE_PROBE_MS,
        heartbeat_warn_ms: HEARTBEAT_WARN_MS,
        heartbeat_error_ms: HEARTBEAT_ERROR_MS,
    }
}

/// 第 attempt 次重连的退避延迟：500ms × 2^min(attempt,4)，封顶 8000ms（attempt 从 0 起）。
pub fn backoff_delay_ms(attempt: usize) -> u64 {
    let shift = attempt.min(4) as u32;
    BACKOFF_BASE_MS.saturating_mul(1u64 << shift).min(BACKOFF_MAX_MS)
}

/// 达到 10 次重连后转 30s 低频，不放弃。
pub fn reconnect_interval_ms(attempt: usize) -> u64 {
    if attempt >= RECONNECT_MAX_ATTEMPTS {
        LOW_FREQ_RECONNECT_MS
    } else {
        backoff_delay_ms(attempt)
    }
}

/// 正常 2s；资源告急降频时 3s，只拉长间隔不改变离线判定。
pub fn effective_probe_interval_ms(degraded: bool) -> u64 {
    if degraded {
        DEGRADE_INTERVAL_MS
    } else {
        POLL_MS
    }
}

#[tauri::command]
pub fn monitor_config() -> ProbePolicy {
    default_probe_policy()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_and_caps_at_eight_seconds() {
        let values: Vec<u64> = (0..6).map(backoff_delay_ms).collect();
        assert_eq!(values, vec![500, 1000, 2000, 4000, 8000, 8000]);
        assert_eq!(backoff_delay_ms(usize::MAX), 8000);
    }

    #[test]
    fn reconnect_switches_to_low_frequency_after_ten_attempts() {
        assert_eq!(reconnect_interval_ms(9), 8000);
        assert_eq!(reconnect_interval_ms(10), 30_000);
        assert_eq!(reconnect_interval_ms(99), 30_000);
    }

    #[test]
    fn degrade_only_extends_probe_interval() {
        assert_eq!(effective_probe_interval_ms(false), 2000);
        assert_eq!(effective_probe_interval_ms(true), 3000);
    }

    #[test]
    fn default_policy_matches_prd_thresholds() {
        let policy = default_probe_policy();
        assert_eq!(policy.poll_ms, 2000);
        assert_eq!(policy.probe_timeout_ms, 1500);
        assert_eq!(policy.max_concurrent_probes, 4);
        assert_eq!(policy.offline_ms, 15_000);
        assert_eq!(policy.offline_miss, 5);
        assert_eq!(policy.degrade_window, 5);
        assert_eq!(policy.degrade_timeout_hits, 2);
        assert_eq!(policy.recover_success_streak, 10);
    }
}