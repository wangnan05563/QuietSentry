use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackoffDecision {
    pub attempt: u32,
    pub delay_ms: u64,
    pub give_up: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DisconnectKind {
    Network,
    Timeout,
    AuthExpired,
    Forbidden,
    Tls,
    Protocol,
}

/// HTTP 401/unauthorized → AuthExpired（停连、需重新配对）；
/// HTTP 403/forbidden/owner_required → Forbidden（业务拒绝，不停连，沿用退避）。
pub fn classify_disconnect(message: &str) -> DisconnectKind {
    let lower = message.to_ascii_lowercase();
    if lower.contains("401") || lower.contains("unauthorized") {
        DisconnectKind::AuthExpired
    } else if lower.contains("403")
        || lower.contains("forbidden")
        || lower.contains("owner_required")
        || lower.contains("permission_denied")
        || lower.contains("member_not_allowed")
    {
        DisconnectKind::Forbidden
    } else if lower.contains("pinnedpubkey") || lower.contains("fingerprint mismatch") || lower.contains("certificate") {
        DisconnectKind::Tls
    } else if lower.contains("timed out") || lower.contains("timeout") {
        DisconnectKind::Timeout
    } else if lower.contains("tls") || lower.contains("handshake") {
        DisconnectKind::Tls
    } else if lower.contains("mjpeg") || lower.contains("boundary") || lower.contains("content-type") {
        DisconnectKind::Protocol
    } else {
        DisconnectKind::Network
    }
}

/// 断流退避：0.5s、1s、2s、4s、8s，之后保持 8s；认证/证书错误不盲目重试。
pub fn next_backoff(attempt: u32, kind: DisconnectKind) -> BackoffDecision {
    if kind == DisconnectKind::AuthExpired {
        return BackoffDecision {
            attempt,
            delay_ms: 0,
            give_up: true,
            reason: "授权过期，需重新配对后再重试".into(),
        };
    }
    if kind == DisconnectKind::Tls {
        return BackoffDecision {
            attempt,
            delay_ms: 0,
            give_up: true,
            reason: "证书校验失败，禁止自动重连直至用户重新核对指纹".into(),
        };
    }
    let exponent = attempt.min(4);
    let delay_ms = (500u64).saturating_mul(1u64 << exponent).min(8000);
    BackoffDecision {
        attempt,
        delay_ms,
        give_up: false,
        reason: match kind {
            DisconnectKind::Timeout => "读超时，按指数退避重试".into(),
            DisconnectKind::Protocol => "MJPEG 分帧异常，按指数退避重试".into(),
            DisconnectKind::Forbidden => "业务拒绝（403，如 owner_required），不触发停连，按指数退避继续探测".into(),
            _ => "网络中断，按指数退避重试".into(),
        },
    }
}

#[tauri::command]
pub fn stream_backoff(attempt: u32, message: String) -> BackoffDecision {
    next_backoff(attempt, classify_disconnect(&message))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_from_half_second_to_eight_seconds() {
        let expected = [500, 1000, 2000, 4000, 8000, 8000, 8000];
        for (attempt, delay) in expected.iter().enumerate() {
            assert_eq!(next_backoff(attempt as u32, DisconnectKind::Network).delay_ms, *delay);
        }
    }

    #[test]
    fn auth_and_tls_failures_do_not_auto_retry() {
        assert!(next_backoff(1, DisconnectKind::AuthExpired).give_up);
        assert!(next_backoff(1, DisconnectKind::Tls).give_up);
        assert!(!next_backoff(1, DisconnectKind::Timeout).give_up);
    }

    #[test]
    fn splits_401_from_403_business_rejection() {
        assert_eq!(classify_disconnect("HTTP 401 Unauthorized"), DisconnectKind::AuthExpired);
        assert_eq!(classify_disconnect("HTTP 403 owner_required"), DisconnectKind::Forbidden);
        assert!(next_backoff(0, DisconnectKind::AuthExpired).give_up);
        let forbidden = next_backoff(2, DisconnectKind::Forbidden);
        assert!(!forbidden.give_up);
        assert_eq!(forbidden.delay_ms, 2000);
        assert!(next_backoff(99, DisconnectKind::Network).delay_ms <= 8000);
    }

    #[test]
    fn classifies_common_disconnect_messages() {
        assert_eq!(classify_disconnect("HTTP 401 Unauthorized"), DisconnectKind::AuthExpired);
        assert_eq!(classify_disconnect("read timed out"), DisconnectKind::Timeout);
        assert_eq!(classify_disconnect("TLS handshake failed"), DisconnectKind::Tls);
        assert_eq!(classify_disconnect("bad MJPEG boundary"), DisconnectKind::Protocol);
        assert_eq!(classify_disconnect("connection reset by peer"), DisconnectKind::Network);
    }
}
