use serde::Serialize;
use std::collections::HashMap;

use crate::addressing::{normalize_manual_target, ManualTarget};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PairingMethod {
    Code,
    Invite,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingClaim {
    pub method: PairingMethod,
    pub target: ManualTarget,
    pub fingerprint: String,
    pub secret_length: usize,
    pub secret_mask: String,
    pub one_time: bool,
}

// 配对失败记账：限制同一目标的连续失败次数，配对限流任务接线后启用。
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct PairingAttemptBook {
    failures: HashMap<String, u32>,
    max_failures: u32,
}

#[allow(dead_code)]
impl PairingAttemptBook {
    pub fn new(max_failures: u32) -> Self {
        Self { failures: HashMap::new(), max_failures }
    }

    pub fn record(&mut self, target: &str, success: bool) -> u32 {
        let entry = self.failures.entry(target.to_string()).or_insert(0);
        if success {
            *entry = 0;
        } else {
            *entry = entry.saturating_add(1);
        }
        *entry
    }

    pub fn remaining(&self, target: &str) -> u32 {
        let used = self.failures.get(target).copied().unwrap_or(0);
        self.max_failures.saturating_sub(used)
    }
}

fn percent_decode(value: &str) -> Result<String, String> {
    let mut out = String::new();
    let chars: Vec<char> = value.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '%' {
            if index + 2 >= chars.len() {
                return Err("链接参数中的百分号编码不完整。".into());
            }
            let hex: String = chars[index + 1..index + 3].iter().collect();
            let code = u8::from_str_radix(&hex, 16).map_err(|_| "链接参数中的百分号编码无效。")?;
            out.push(code as char);
            index += 3;
        } else if chars[index] == '+' {
            out.push(' ');
            index += 1;
        } else {
            out.push(chars[index]);
            index += 1;
        }
    }
    Ok(out)
}

fn query_pairs(link: &str) -> Result<HashMap<String, String>, String> {
    let query = link.split_once('?').map(|(_, q)| q).ok_or("配对链接缺少查询参数。")?;
    let mut pairs = HashMap::new();
    for item in query.split('&') {
        if item.is_empty() {
            continue;
        }
        let (key, value) = item.split_once('=').ok_or("配对链接参数格式不正确。")?;
        pairs.insert(percent_decode(key)?, percent_decode(value)?);
    }
    Ok(pairs)
}

fn looks_like_invite(value: &str) -> bool {
    (16..=64).contains(&value.len()) && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn fingerprint_or_fallback(value: Option<&str>, fallback: &str) -> Result<String, String> {
    let fingerprint = value.map(str::trim).filter(|v| !v.is_empty()).unwrap_or(fallback).trim().to_string();
    if fingerprint.is_empty() {
        return Err("配对前必须核对设备指纹；请先发现设备或从邀请链接读取指纹。".into());
    }
    if fingerprint.len() > 160 || !fingerprint.chars().all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '-' || c == '_') {
        return Err("设备指纹格式不正确。".into());
    }
    Ok(fingerprint)
}

pub fn normalize_pairing_claim(
    raw_secret: &str,
    fallback_host: &str,
    fallback_port: u16,
    fallback_fingerprint: &str,
) -> Result<PairingClaim, String> {
    let raw = raw_secret.trim();
    if raw.is_empty() {
        return Err("请输入 6 位配对码、邀请令牌或邀请链接。".into());
    }
    let mut host = fallback_host.trim().to_string();
    let mut port = fallback_port;
    let mut fingerprint = fallback_fingerprint.trim().to_string();
    let mut method = None;
    let mut secret = raw.to_string();

    if raw.starts_with("quietsentry://") {
        let (scheme, _) = raw.split_once('?').ok_or("配对链接缺少设备参数。")?;
        let params = query_pairs(raw)?;
        method = match scheme {
            "quietsentry://pair" => Some(PairingMethod::Code),
            "quietsentry://join" => Some(PairingMethod::Invite),
            _ => return Err("不是 QuietSentry 配对链接。".into()),
        };
        host = params.get("host").cloned().unwrap_or_default();
        port = params
            .get("port")
            .ok_or("配对链接缺少端口。")?
            .parse::<u16>()
            .map_err(|_| "配对链接端口无效。")?;
        fingerprint = fingerprint_or_fallback(params.get("fp").map(String::as_str), "")?;
        secret = match method {
            Some(PairingMethod::Code) => params.get("code").cloned().ok_or("配对链接缺少配对码。")?,
            Some(PairingMethod::Invite) => params.get("invite").cloned().ok_or("邀请链接缺少邀请令牌。")?,
            None => unreachable!(),
        };
    }

    let target = normalize_manual_target(&host, port)?;
    if target.http_only {
        return Err("HTTP-only 设备不能配对；P0 只允许 HTTPS 与证书指纹 pin。".into());
    }
    let fingerprint = fingerprint_or_fallback(Some(&fingerprint), "")?;

    let method = method.unwrap_or_else(|| {
        if raw.chars().all(|c| c.is_ascii_digit()) && raw.len() == 6 {
            PairingMethod::Code
        } else {
            PairingMethod::Invite
        }
    });

    match method {
        PairingMethod::Code => {
            if !(secret.len() == 6 && secret.chars().all(|c| c.is_ascii_digit())) {
                return Err("配对码必须是 6 位数字。".into());
            }
        }
        PairingMethod::Invite => {
            if !looks_like_invite(&secret) {
                return Err("邀请令牌格式不正确：应为 16–64 位 base64url 字符，或完整邀请链接。".into());
            }
        }
    }

    let secret_mask = match method {
        PairingMethod::Code => "••••••".to_string(),
        PairingMethod::Invite => format!("{}…{}", &secret[..4], &secret[secret.len() - 4..]),
    };
    Ok(PairingClaim {
        method,
        target,
        fingerprint,
        secret_length: secret.len(),
        secret_mask,
        one_time: method == PairingMethod::Invite,
    })
}

#[tauri::command]
pub fn validate_pairing_claim(
    secret: String,
    host: String,
    port: u16,
    fingerprint: String,
) -> Result<PairingClaim, String> {
    normalize_pairing_claim(&secret, &host, port, &fingerprint)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_code(seed: usize) -> String {
        format!("{:06}", seed % 1_000_000)
    }

    #[test]
    fn accepts_one_hundred_valid_codes_without_format_failures() {
        let mut accepted = 0;
        for seed in 0..100 {
            let code = valid_code(seed);
            if normalize_pairing_claim(&code, "192.168.1.42", 8443, "SHA256:ABCD").is_ok() {
                accepted += 1;
            }
        }
        assert_eq!(accepted, 100, "有效 6 位码格式通过率必须为 100%（NFR-03）");
    }

    #[test]
    fn rejects_wrong_pairing_code_formats() {
        for bad in ["12345", "1234567", "12a456", ""] {
            assert!(normalize_pairing_claim(bad, "192.168.1.42", 8443, "SHA256:ABCD").is_err(), "应拒绝 {bad}");
        }
    }

    #[test]
    fn accepts_invite_token_and_marks_one_time() {
        let claim = normalize_pairing_claim("AbCdEfGhIjKlMnOpQrStUv", "camera.local", 9443, "SHA256:1234").unwrap();
        assert_eq!(claim.method, PairingMethod::Invite);
        assert!(claim.one_time);
        assert_eq!(claim.secret_length, 22);
        assert!(claim.secret_mask.starts_with("AbCd"));
        assert!(!claim.secret_mask.contains("GhIjKlMn"));
    }

    #[test]
    fn parses_join_link_and_percent_encoded_host() {
        let claim = normalize_pairing_claim(
            "quietsentry://join?host=camera%2Dlab.local&port=9443&invite=AbCdEfGhIjKlMnOpQrStUv&fp=SHA256%3A1234",
            "",
            8443,
            "",
        )
        .unwrap();
        assert_eq!(claim.target.host, "camera-lab.local");
        assert_eq!(claim.target.port, 9443);
        assert_eq!(claim.fingerprint, "SHA256:1234");
        assert_eq!(claim.method, PairingMethod::Invite);
    }

    #[test]
    fn rejects_non_quietsentry_links_and_http_only() {
        assert!(normalize_pairing_claim("https://evil.example/pair?code=123456", "192.168.1.42", 8443, "SHA256:ABCD").is_err());
        assert!(normalize_pairing_claim("123456", "192.168.1.57", 8080, "SHA256:ABCD").is_err());
    }

    #[test]
    fn attempt_book_locks_after_failures_and_resets_on_success() {
        let mut book = PairingAttemptBook::new(5);
        for _ in 0..5 {
            book.record("192.168.1.42", false);
        }
        assert_eq!(book.remaining("192.168.1.42"), 0);
        book.record("192.168.1.42", true);
        assert_eq!(book.remaining("192.168.1.42"), 5);
    }
}
