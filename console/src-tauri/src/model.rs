// 模型层：类型契约由单元测试锁定（serde 命名、校验规则），设备记录/事件缓存
// 等命令将在后续任务接线。接线完成前对非测试构建放宽 dead_code，接线后删除本行。
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

pub fn valid_device_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|item| item.is_ascii_alphanumeric() || matches!(item, '-' | '_' | '.'))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeviceRole {
    Owner,
    Member,
    Guest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceState {
    Unknown,
    Discovering,
    Unpaired,
    Online,
    Offline,
    Paused,
    Masked,
    AuthExpired,
    Insecure,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SecurityMode {
    HttpsPinned,
    HttpOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    Motion,
    Person,
    Sound,
    CameraOffline,
    StorageFull,
    Masked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CacheState {
    Cached,
    Missing,
    Locked,
    Protected,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceRecord {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub role: DeviceRole,
    pub last_seen: String,
    pub security_mode: SecurityMode,
    pub state: DeviceState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialRef {
    pub device_id: String,
    pub credential_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventRecord {
    pub id: String,
    pub device_id: String,
    pub remote_id: String,
    pub event_type: EventKind,
    pub occurred_at: String,
    pub received_at: String,
    pub confidence: f32,
    pub locked: bool,
    pub cache_state: CacheState,
    pub clip_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheItem {
    pub id: String,
    pub event_id: String,
    pub path: String,
    pub size_bytes: u64,
    pub protected: bool,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreferenceRecord {
    pub key: String,
    pub value: String,
    pub schema_version: i64,
}

pub fn validate_device(record: &DeviceRecord) -> Result<(), String> {
    if !valid_device_id(&record.id) {
        return Err("device.id 仅允许字母、数字、-_.，长度 1–64".to_string());
    }
    if record.name.trim().is_empty() || record.name.chars().count() > 64 {
        return Err("device.name 必须为 1–64 个字符".to_string());
    }
    if record.host.trim().is_empty() || record.port == 0 {
        return Err("device.host/port 无效".to_string());
    }
    if record.role == DeviceRole::Owner && record.fingerprint.trim().is_empty() {
        return Err("Owner 设备必须带证书指纹".to_string());
    }
    if record.security_mode == SecurityMode::HttpOnly && record.state != DeviceState::Insecure {
        return Err("HTTP-only 设备只能处于 insecure 状态".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_device() -> DeviceRecord {
        DeviceRecord {
            id: "camera-front-door".to_string(),
            name: "前门".to_string(),
            host: "192.168.1.42".to_string(),
            port: 8443,
            fingerprint: "SHA256:AA:BB:CC".to_string(),
            role: DeviceRole::Owner,
            last_seen: "2026-11-29T06:00:00+08:00".to_string(),
            security_mode: SecurityMode::HttpsPinned,
            state: DeviceState::Online,
        }
    }

    #[test]
    fn device_serializes_with_stable_camel_case_fields() {
        let json = serde_json::to_string(&sample_device()).expect("serialize");
        assert!(json.contains("\"securityMode\":\"https-pinned\""));
        assert!(json.contains("\"lastSeen\""));
        let parsed: DeviceRecord = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(parsed, sample_device());
    }

    #[test]
    fn rejects_http_only_online_and_invalid_ids() {
        let mut device = sample_device();
        device.id = "bad id".to_string();
        assert!(validate_device(&device).is_err());
        device.id = "front".to_string();
        device.security_mode = SecurityMode::HttpOnly;
        device.state = DeviceState::Online;
        assert!(validate_device(&device).is_err());
        device.state = DeviceState::Insecure;
        assert!(validate_device(&device).is_ok());
    }

    #[test]
    fn event_and_cache_records_roundtrip() {
        let event = EventRecord {
            id: "evt-1".to_string(),
            device_id: "camera-front-door".to_string(),
            remote_id: "42".to_string(),
            event_type: EventKind::Person,
            occurred_at: "2026-11-29T06:01:00+08:00".to_string(),
            received_at: "2026-11-29T06:01:02+08:00".to_string(),
            confidence: 0.96,
            locked: true,
            cache_state: CacheState::Protected,
            clip_available: true,
        };
        let json = serde_json::to_string(&event).expect("event json");
        assert!(json.contains("\"eventType\":\"person\""));
        let parsed: EventRecord = serde_json::from_str(&json).expect("event parse");
        assert_eq!(parsed, event);

        let cache = CacheItem {
            id: "cache-1".to_string(),
            event_id: "evt-1".to_string(),
            path: r"C:\Users\hspcadmin\AppData\Roaming\com.quietsentry.console\clips\evt-1.mp4".to_string(),
            size_bytes: 5_000_000,
            protected: true,
            expires_at: None,
        };
        assert!(serde_json::to_string(&cache).expect("cache json").contains("\"sizeBytes\":5000000"));
    }
}
