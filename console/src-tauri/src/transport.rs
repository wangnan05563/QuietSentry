use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportPolicy {
    pub port: u16,
    pub scheme: String,
    pub secure: bool,
    pub can_pair: bool,
    pub can_send_token: bool,
    pub label: String,
    pub reason: Option<String>,
}

pub fn classify_transport(port: u16) -> TransportPolicy {
    if port == 80 || port == 8080 {
        TransportPolicy {
            port,
            scheme: "http".into(),
            secure: false,
            can_pair: false,
            can_send_token: false,
            label: "HTTP-only，不安全".into(),
            reason: Some("P0 禁止经 HTTP 发送配对令牌、事件或控制命令。".into()),
        }
    } else {
        TransportPolicy {
            port,
            scheme: "https".into(),
            secure: true,
            can_pair: true,
            can_send_token: true,
            label: "HTTPS + 证书指纹 pin".into(),
            reason: None,
        }
    }
}

#[tauri::command]
pub fn transport_policy(port: u16) -> TransportPolicy {
    classify_transport(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_http_only_ports_as_insecure_and_unpairable() {
        for port in [80, 8080] {
            let policy = classify_transport(port);
            assert!(!policy.secure);
            assert!(!policy.can_pair);
            assert!(!policy.can_send_token);
            assert!(policy.reason.is_some());
        }
    }

    #[test]
    fn https_ports_allow_pairing_with_pin() {
        for port in [443, 8443, 9443] {
            let policy = classify_transport(port);
            assert!(policy.secure);
            assert!(policy.can_pair);
            assert!(policy.can_send_token);
            assert_eq!(policy.scheme, "https");
        }
    }
}
