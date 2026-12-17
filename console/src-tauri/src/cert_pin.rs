use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateVerdict {
    pub trusted: bool,
    pub block_media: bool,
    pub requires_user_reverification: bool,
    pub reason: String,
    pub expected: String,
    pub observed: String,
}

fn normalize_fingerprint(value: &str) -> String {
    let trimmed = value.trim();
    let without_prefix = if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("SHA256:") {
        &trimmed[7..]
    } else {
        trimmed
    };
    without_prefix
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// 把设备返回的 TLS 证书公钥指纹（64 位十六进制 SHA-256，允许冒号/大小写/SHA256: 前缀）
/// 归一为小写无分隔 64 位十六进制；不是完整 SHA-256 时拒绝，禁止退回 `--insecure`。
pub fn normalize_pin_fingerprint(fingerprint: &str) -> Result<String, String> {
    let normalized = normalize_fingerprint(fingerprint);
    if normalized.len() != 64 {
        return Err(format!(
            "TLS 证书指纹不是完整 SHA-256（需要 64 位十六进制，实际 {} 位），已拒绝建立证书 pin",
            normalized.len()
        ));
    }
    Ok(normalized.to_ascii_lowercase())
}

/// 生成 curl `--pinnedpubkey` 参数值 `sha256//<base64>`：base64 内容为 32 字节 SHA-256 摘要。
pub fn pinned_pubkey_value(fingerprint: &str) -> Result<String, String> {
    let normalized = normalize_pin_fingerprint(fingerprint)?;
    let mut bytes = Vec::with_capacity(32);
    let chars: Vec<char> = normalized.chars().collect();
    for pair in chars.chunks(2) {
        let hi = pair[0].to_digit(16).ok_or_else(|| "指纹包含非法十六进制字符".to_string())?;
        let lo = pair[1].to_digit(16).ok_or_else(|| "指纹包含非法十六进制字符".to_string())?;
        bytes.push(((hi << 4) | lo) as u8);
    }
    Ok(format!("sha256//{}", STANDARD.encode(bytes)))
}

pub fn evaluate_certificate_pin(expected: &str, observed: &str) -> CertificateVerdict {
    let expected_norm = normalize_fingerprint(expected);
    let observed_norm = normalize_fingerprint(observed);
    if observed_norm.is_empty() {
        return CertificateVerdict {
            trusted: false,
            block_media: true,
            requires_user_reverification: true,
            reason: "missing_observed_fingerprint".into(),
            expected: expected.to_string(),
            observed: observed.to_string(),
        };
    }
    if expected_norm.is_empty() {
        return CertificateVerdict {
            trusted: false,
            block_media: true,
            requires_user_reverification: true,
            reason: "unpinned_certificate".into(),
            expected: expected.to_string(),
            observed: observed.to_string(),
        };
    }
    if expected_norm == observed_norm {
        CertificateVerdict {
            trusted: true,
            block_media: false,
            requires_user_reverification: false,
            reason: "trusted".into(),
            expected: expected.to_string(),
            observed: observed.to_string(),
        }
    } else {
        CertificateVerdict {
            trusted: false,
            block_media: true,
            requires_user_reverification: true,
            reason: "certificate_fingerprint_changed".into(),
            expected: expected.to_string(),
            observed: observed.to_string(),
        }
    }
}

// 指纹不匹配时是否允许用户显式确认后重连：证书固定任务接线后启用。
#[allow(dead_code)]
pub fn allow_repin(verdict: &CertificateVerdict, explicit_user_confirmation: bool) -> bool {
    !verdict.trusted && verdict.requires_user_reverification && explicit_user_confirmation
}

#[tauri::command]
pub fn verify_certificate_pin(expected: String, observed: String) -> CertificateVerdict {
    evaluate_certificate_pin(&expected, &observed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_same_fingerprint_with_case_and_colon_differences() {
        let verdict = evaluate_certificate_pin(
            "SHA256:7C:2A:91:4E:10:88:B2:6D",
            "sha256:7c2a914e1088b26d",
        );
        assert!(verdict.trusted);
        assert!(!verdict.block_media);
        assert_eq!(verdict.reason, "trusted");
    }

    #[test]
    fn aborts_media_on_changed_fingerprint_and_requires_reverification() {
        let verdict = evaluate_certificate_pin(
            "SHA256:7C:2A:91:4E:10:88:B2:6D",
            "SHA256:7C:2A:91:4E:10:88:B2:7E",
        );
        assert!(!verdict.trusted);
        assert!(verdict.block_media);
        assert!(verdict.requires_user_reverification);
        assert_eq!(verdict.reason, "certificate_fingerprint_changed");
    }

    #[test]
    fn never_repins_without_explicit_confirmation() {
        let verdict = evaluate_certificate_pin("SHA256:AA", "SHA256:BB");
        assert!(!allow_repin(&verdict, false));
        assert!(allow_repin(&verdict, true));
        assert!(!allow_repin(&evaluate_certificate_pin("SHA256:AA", "SHA256:AA"), true));
    }

    #[test]
    fn missing_or_unpinned_certificate_blocks_media() {
        assert!(evaluate_certificate_pin("SHA256:AA", "").block_media);
        assert!(evaluate_certificate_pin("", "SHA256:BB").block_media);
    }

    #[test]
    fn builds_curl_pinned_pubkey_from_full_sha256_fingerprint() {
        let fp = "E3:B0:C4:42:98:FC:1C:14:9A:FB:F4:C8:99:6F:B9:24:27:AE:41:E4:64:9B:93:4C:A4:95:99:1B:78:52:B8:55";
        let value = pinned_pubkey_value(fp).expect("full fingerprint should pin");
        assert_eq!(value, "sha256//47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=");
        assert!(value.starts_with("sha256//"));
        assert_eq!(value.len(), "sha256//".len() + 44);
        // 大小写、冒号、SHA256: 前缀不影响结果
        assert_eq!(pinned_pubkey_value("sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855").unwrap(), value);
    }

    #[test]
    fn rejects_short_or_empty_fingerprint_instead_of_falling_back_insecure() {
        assert!(pinned_pubkey_value("SHA256:7C:2A:91:4E:10:88:B2:6D").is_err());
        assert!(pinned_pubkey_value("").is_err());
        assert!(normalize_pin_fingerprint("7C2A914E1088B26D").is_err());
    }

    #[test]
    fn address_change_does_not_skip_pin_check() {
        // 指纹相同即同一证书；地址不是信任依据，VPN/换网段后仍按 pin 校验。
        assert!(evaluate_certificate_pin("SHA256:ABC123", "sha256:ab:c1:23").trusted);
    }
}
