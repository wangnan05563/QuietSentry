use serde::Serialize;
use std::{ffi::c_void, ptr, slice};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NOT_FOUND},
    Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    },
};

const TARGET_PREFIX: &str = "QuietSentry/device/";
const MAX_TOKEN_BYTES: usize = 512;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CredentialRecord {
    pub device_id: String,
    pub target_name: String,
    pub backend: &'static str,
    pub token_length: usize,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub device_id: String,
    pub present: bool,
    pub backend: &'static str,
}

fn validate_device_id(device_id: &str) -> Result<(), String> {
    if device_id.is_empty() || device_id.len() > 64 {
        return Err("设备标识长度必须在 1–64 之间".to_string());
    }
    if !device_id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        return Err("设备标识只能包含字母、数字、连字符、下划线或点".to_string());
    }
    Ok(())
}

fn target_name(device_id: &str) -> Result<String, String> {
    validate_device_id(device_id)?;
    Ok(format!("{TARGET_PREFIX}{device_id}"))
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn win_error(context: &str) -> String {
    let code = unsafe { GetLastError() };
    format!("{context}失败（Windows 错误码 {code}）")
}

fn write_raw(target: &str, token: &str) -> Result<(), String> {
    if token.is_empty() {
        return Err("令牌不能为空".to_string());
    }
    if token.len() > MAX_TOKEN_BYTES {
        return Err(format!("令牌超过 Credential Manager 上限（{MAX_TOKEN_BYTES} 字节）"));
    }

    let mut target_w = wide(target);
    let mut user_w = wide("local-user");
    let mut comment_w = wide("QuietSentry 设备令牌，仅 Rust core 可读");
    let mut blob = token.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target_w.as_mut_ptr(),
        Comment: comment_w.as_mut_ptr(),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        UserName: user_w.as_mut_ptr(),
        ..Default::default()
    };

    let written = unsafe { CredWriteW(&credential, 0) };
    blob.fill(0);
    if written == 0 {
        return Err(win_error("写入 Windows Credential Manager "));
    }
    Ok(())
}

fn read_raw(target: &str) -> Result<Option<String>, String> {
    let target_w = wide(target);
    let mut credential_ptr: *mut CREDENTIALW = ptr::null_mut();
    let read = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential_ptr) };
    if read == 0 {
        let code = unsafe { GetLastError() };
        if code == ERROR_NOT_FOUND {
            return Ok(None);
        }
        return Err(format!("读取 Windows Credential Manager 失败（Windows 错误码 {code}）"));
    }
    if credential_ptr.is_null() {
        return Err("Windows Credential Manager 返回空凭据".to_string());
    }

    let credential = unsafe { &*credential_ptr };
    let bytes = unsafe {
        slice::from_raw_parts(credential.CredentialBlob, credential.CredentialBlobSize as usize)
    }
    .to_vec();
    unsafe { CredFree(credential_ptr as *const c_void) };

    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "凭据内容不是合法 UTF-8".to_string())
}

fn delete_raw(target: &str) -> Result<bool, String> {
    let target_w = wide(target);
    let deleted = unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
    if deleted == 0 {
        let code = unsafe { GetLastError() };
        if code == ERROR_NOT_FOUND {
            return Ok(false);
        }
        return Err(format!("删除 Windows Credential Manager 失败（Windows 错误码 {code}）"));
    }
    Ok(true)
}

pub fn store_device_token(device_id: &str, token: &str) -> Result<CredentialRecord, String> {
    let target = target_name(device_id)?;
    write_raw(&target, token)?;
    Ok(CredentialRecord {
        device_id: device_id.to_string(),
        target_name: target,
        backend: "windows-credential-manager",
        token_length: token.len(),
    })
}

pub fn device_status(device_id: &str) -> Result<CredentialStatus, String> {
    let target = target_name(device_id)?;
    let present = read_raw(&target)?.is_some();
    Ok(CredentialStatus {
        device_id: device_id.to_string(),
        present,
        backend: "windows-credential-manager",
    })
}

pub fn remove_device_token(device_id: &str) -> Result<bool, String> {
    let target = target_name(device_id)?;
    delete_raw(&target)
}

#[allow(dead_code)]
pub fn read_device_token(device_id: &str) -> Result<Option<String>, String> {
    let target = target_name(device_id)?;
    read_raw(&target)
}

#[tauri::command]
pub fn credential_provision(device_id: String) -> Result<CredentialRecord, String> {
    let token = format!("qs_{}", Uuid::new_v4().simple());
    store_device_token(&device_id, &token)
}

#[tauri::command]
pub fn credential_status(device_id: String) -> Result<CredentialStatus, String> {
    device_status(&device_id)
}

#[tauri::command]
pub fn credential_remove(device_id: String) -> Result<bool, String> {
    remove_device_token(&device_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_device_id() -> String {
        format!("test-{}", Uuid::new_v4().simple())
    }

    #[test]
    fn rejects_invalid_device_id_and_oversize_token() {
        assert!(target_name("../escape").is_err());
        assert!(target_name("has space").is_err());
        let target = target_name("valid-device_01").expect("valid id");
        assert_eq!(target, "QuietSentry/device/valid-device_01");
        assert!(write_raw(&target, &"x".repeat(MAX_TOKEN_BYTES + 1)).is_err());
    }

    #[test]
    fn roundtrips_token_through_windows_credential_manager() {
        let device_id = test_device_id();
        let token = "qs_test_token_7c1f4d2e";
        let record = store_device_token(&device_id, token).expect("store token");
        assert_eq!(record.backend, "windows-credential-manager");
        assert_eq!(record.token_length, token.len());

        let status = device_status(&device_id).expect("status");
        assert!(status.present);
        assert_eq!(read_device_token(&device_id).expect("read"), Some(token.to_string()));

        assert!(remove_device_token(&device_id).expect("remove"));
        assert!(!device_status(&device_id).expect("status after remove").present);
    }

    #[test]
    fn removes_missing_token_idempotently() {
        let device_id = test_device_id();
        assert!(!remove_device_token(&device_id).expect("remove missing"));
    }
}
