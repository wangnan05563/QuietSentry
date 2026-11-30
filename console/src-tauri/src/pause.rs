use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseRole {
    Owner,
    Member,
    Guest,
}

impl PauseRole {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "Owner" => Some(Self::Owner),
            "Member" => Some(Self::Member),
            "Guest" => Some(Self::Guest),
            _ => None,
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PauseRequest {
    pub endpoint: String,
    pub method: &'static str,
    pub requires_local_recovery: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PauseAuthorization {
    pub allowed: bool,
    pub code: &'static str,
    pub message: String,
}

/// 仅 Owner 可在在线设备上发起暂停；恢复永远只能 Android 本机确认。
pub fn authorize_pause(role: PauseRole, device_state: &str) -> PauseAuthorization {
    if role != PauseRole::Owner {
        return PauseAuthorization {
            allowed: false,
            code: "owner_required",
            message: "只有 Owner 可以暂停采集；当前角色仅可查看。".to_string(),
        };
    }
    if device_state != "online" {
        return PauseAuthorization {
            allowed: false,
            code: "device_not_online",
            message: format!("设备状态为 {device_state}，只有在线设备可以请求暂停。"),
        };
    }
    PauseAuthorization {
        allowed: true,
        code: "ok",
        message: "允许发起暂停；必须轮询 /api/status 确认 paused=true。".to_string(),
    }
}

// 组装暂停请求端点：暂停下发任务接线后启用（PauseRequest 随之启用）。
#[allow(dead_code)]
pub fn pause_request(host: &str, port: u16) -> Result<PauseRequest, String> {
    if host.trim().is_empty() {
        return Err("host_required: 设备地址为空".to_string());
    }
    if !(1..=65535).contains(&port) {
        return Err("port_invalid: 设备端口无效".to_string());
    }
    if matches!(port, 80 | 8080) {
        return Err("http_only: 不允许向 HTTP-only 端口发送暂停指令".to_string());
    }
    Ok(PauseRequest {
        endpoint: format!("https://{host}:{port}/api/pause"),
        method: "POST",
        requires_local_recovery: true,
    })
}

#[tauri::command]
pub fn pause_precheck(role: String, device_state: String) -> Result<PauseAuthorization, String> {
    let parsed = PauseRole::parse(&role).ok_or_else(|| format!("invalid_role: 未知角色 {role}"))?;
    Ok(authorize_pause(parsed, &device_state))
}

pub const PAUSE_POLL_INTERVAL_MS: u64 = 500;
pub const PAUSE_POLL_TIMEOUT_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseObservation {
    Pending,
    Confirmed,
    NotRunning,
    Unauthorized,
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PausePollStep {
    pub observation: PauseObservation,
    pub next_delay_ms: u64,
    pub expired: bool,
    pub code: &'static str,
}

/// 解析设备 /api/status：只有 paused=true 才算成功；not running 不能伪装成功。
/// 暂停轮询任务接线后启用（PauseObservation/PausePollStep/轮询常量随之启用）。
#[allow(dead_code)]
pub fn evaluate_pause_status(body: &str, elapsed_ms: u64) -> PausePollStep {
    let expired = elapsed_ms >= PAUSE_POLL_TIMEOUT_MS;
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let Some(value) = parsed else {
        return PausePollStep { observation: PauseObservation::Invalid, next_delay_ms: 0, expired: true, code: "invalid_status" };
    };
    if value.get("running").and_then(|item| item.as_bool()) == Some(false) {
        return PausePollStep { observation: PauseObservation::NotRunning, next_delay_ms: 0, expired: true, code: "not_running" };
    }
    match value.get("paused").and_then(|item| item.as_bool()) {
        Some(true) => PausePollStep { observation: PauseObservation::Confirmed, next_delay_ms: 0, expired, code: "paused_confirmed" },
        Some(false) if !expired => PausePollStep { observation: PauseObservation::Pending, next_delay_ms: PAUSE_POLL_INTERVAL_MS, expired: false, code: "pending" },
        Some(false) => PausePollStep { observation: PauseObservation::Pending, next_delay_ms: 0, expired: true, code: "pause_timeout" },
        None => PausePollStep { observation: PauseObservation::Unauthorized, next_delay_ms: 0, expired: true, code: "unauthorized" },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_online_can_pause() {
        let verdict = authorize_pause(PauseRole::Owner, "online");
        assert!(verdict.allowed);
        assert_eq!(verdict.code, "ok");
    }

    #[test]
    fn offline_paused_or_other_state_rejected() {
        for state in ["offline", "paused", "masked", "auth_expired", "insecure"] {
            let verdict = authorize_pause(PauseRole::Owner, state);
            assert!(!verdict.allowed);
            assert_eq!(verdict.code, "device_not_online");
        }
    }

    #[test]
    fn member_and_guest_are_rejected_with_owner_required() {
        for role in [PauseRole::Member, PauseRole::Guest] {
            let verdict = authorize_pause(role, "online");
            assert!(!verdict.allowed);
            assert_eq!(verdict.code, "owner_required");
            assert!(verdict.message.contains("只有 Owner"));
        }
    }

    #[test]
    fn unknown_role_is_not_silently_treated_as_owner() {
        assert!(PauseRole::parse("Admin").is_none());
        assert!(PauseRole::parse("owner").is_none());
    }

    #[test]
    fn pause_request_requires_https_port() {
        let request = pause_request("192.168.1.42", 8443).unwrap();
        assert_eq!(request.endpoint, "https://192.168.1.42:8443/api/pause");
        assert!(request.requires_local_recovery);
        assert!(pause_request("192.168.1.42", 8080).unwrap_err().starts_with("http_only"));
        assert!(pause_request("", 8443).unwrap_err().starts_with("host_required"));
    }

    #[test]
    fn poll_waits_until_paused_true() {
        let pending = evaluate_pause_status(r#"{"running":true,"paused":false}"#, 1200);
        assert_eq!(pending.observation, PauseObservation::Pending);
        assert_eq!(pending.next_delay_ms, PAUSE_POLL_INTERVAL_MS);
        assert!(!pending.expired);

        let confirmed = evaluate_pause_status(r#"{"running":true,"paused":true}"#, 1700);
        assert_eq!(confirmed.observation, PauseObservation::Confirmed);
        assert_eq!(confirmed.code, "paused_confirmed");
    }

    #[test]
    fn poll_reports_not_running_and_timeout() {
        let not_running = evaluate_pause_status(r#"{"running":false}"#, 500);
        assert_eq!(not_running.observation, PauseObservation::NotRunning);
        assert_eq!(not_running.code, "not_running");

        let timeout = evaluate_pause_status(r#"{"running":true,"paused":false}"#, PAUSE_POLL_TIMEOUT_MS);
        assert!(timeout.expired);
        assert_eq!(timeout.code, "pause_timeout");

        let invalid = evaluate_pause_status("not-json", 500);
        assert_eq!(invalid.observation, PauseObservation::Invalid);
        assert_eq!(invalid.code, "invalid_status");
    }
}
