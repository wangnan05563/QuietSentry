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
    fn address_change_does_not_skip_pin_check() {
        // 指纹相同即同一证书；地址不是信任依据，VPN/换网段后仍按 pin 校验。
        assert!(evaluate_certificate_pin("SHA256:ABC123", "sha256:ab:c1:23").trusted);
    }
}
