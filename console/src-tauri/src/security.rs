use serde::Serialize;

const CAPABILITIES_JSON: &str = include_str!("../capabilities/default.json");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityAudit {
    pub identifier: String,
    pub permissions: Vec<String>,
    pub forbidden: Vec<String>,
    pub minimal: bool,
}

fn forbidden_permission(permission: &str) -> bool {
    let value = permission.to_ascii_lowercase();
    value.contains("shell")
        || value.contains("exec")
        || value.contains("spawn")
        || value.starts_with("fs:")
        || value.contains("filesystem")
        || value.starts_with("http:")
        || value.contains("http_request")
        || value.starts_with("socket:")
        || value.contains("opener")
        || value.contains("credential-read")
        || value.contains("credential_read")
}

pub fn audit_capabilities(json: &str) -> Result<CapabilityAudit, String> {
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|error| format!("capabilities JSON 无法解析: {error}"))?;
    let identifier = value
        .get("identifier")
        .and_then(|item| item.as_str())
        .ok_or_else(|| "capabilities 缺少 identifier".to_string())?
        .to_string();
    let permissions = value
        .get("permissions")
        .and_then(|item| item.as_array())
        .ok_or_else(|| "capabilities 缺少 permissions".to_string())?
        .iter()
        .filter_map(|item| item.as_str().map(ToString::to_string))
        .collect::<Vec<_>>();
    let forbidden = permissions
        .iter()
        .filter(|permission| forbidden_permission(permission))
        .cloned()
        .collect::<Vec<_>>();
    let minimal = forbidden.is_empty()
        && permissions
            .iter()
            .all(|permission| permission == "core:default");
    Ok(CapabilityAudit {
        identifier,
        permissions,
        forbidden,
        minimal,
    })
}

#[tauri::command]
pub fn capability_audit() -> Result<CapabilityAudit, String> {
    audit_capabilities(CAPABILITIES_JSON)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_capabilities_are_minimal_and_forbid_shell_fs_credentials() {
        let audit = audit_capabilities(CAPABILITIES_JSON).expect("capabilities should parse");
        assert_eq!(audit.identifier, "default");
        assert!(audit.permissions.iter().all(|item| item == "core:default"));
        assert!(audit.forbidden.is_empty());
        assert!(audit.minimal);
    }

    #[test]
    fn rejects_shell_filesystem_and_credential_permissions() {
        let json = r#"{
          "identifier": "bad",
          "permissions": ["core:default", "shell:allow-execute", "fs:allow-write", "credential-read"]
        }"#;
        let audit = audit_capabilities(json).expect("capabilities should parse");
        assert_eq!(audit.forbidden.len(), 3);
        assert!(!audit.minimal);
    }
}
