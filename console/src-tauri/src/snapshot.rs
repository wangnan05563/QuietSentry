use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotReceipt {
    pub path: String,
    pub filename: String,
    pub bytes: usize,
    pub captured_at: String,
}

fn sanitize_stem(device_name: &str) -> String {
    let cleaned: String = device_name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&ch) || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "device".to_string()
    } else {
        trimmed.chars().take(32).collect()
    }
}

pub fn snapshot_filename(device_name: &str, captured_at: &str) -> String {
    let stamp = captured_at.replace([':', ' ', '/', '\\'], "-");
    format!("{}-{}.jpg", sanitize_stem(device_name), stamp)
}

fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let mut candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(filename).file_stem().and_then(|s| s.to_str()).unwrap_or("snapshot");
    let extension = Path::new(filename).extension().and_then(|s| s.to_str()).unwrap_or("jpg");
    for index in 1..1000 {
        candidate = dir.join(format!("{stem}-{index}.{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-overflow.{extension}"))
}

pub fn validate_jpeg(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 4 {
        return Err("帧不完整：JPEG 数据过短".to_string());
    }
    if bytes[..2] != [0xFF, 0xD8] || bytes[bytes.len() - 2..] != [0xFF, 0xD9] {
        return Err("帧不完整：缺少 JPEG SOI/EOI 标记".to_string());
    }
    Ok(())
}

pub fn save_snapshot_bytes(
    dir: &Path,
    device_name: &str,
    captured_at: &str,
    bytes: &[u8],
) -> Result<SnapshotReceipt, String> {
    validate_jpeg(bytes)?;
    fs::create_dir_all(dir).map_err(|error| format!("创建快照目录失败：{error}"))?;
    let filename = snapshot_filename(device_name, captured_at);
    let path = unique_path(dir, &filename);
    fs::write(&path, bytes).map_err(|error| format!("写入快照失败：{error}"))?;
    let final_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(&filename)
        .to_string();
    Ok(SnapshotReceipt {
        path: path.to_string_lossy().to_string(),
        filename: final_name,
        bytes: bytes.len(),
        captured_at: captured_at.to_string(),
    })
}

pub fn decode_frame_base64(frame_base64: &str) -> Result<Vec<u8>, String> {
    let payload = frame_base64
        .strip_prefix("data:image/jpeg;base64,")
        .unwrap_or(frame_base64);
    if payload.trim().is_empty() {
        return Err("no_frame: 当前没有可保存的画面，请先打开实时流".to_string());
    }
    STANDARD
        .decode(payload.trim())
        .map_err(|error| format!("invalid_frame: 帧解码失败：{error}"))
}

#[tauri::command]
pub fn save_snapshot(
    app: tauri::AppHandle,
    device_name: String,
    captured_at: String,
    frame_base64: String,
) -> Result<SnapshotReceipt, String> {
    let bytes = decode_frame_base64(&frame_base64)?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("获取应用数据目录失败：{error}"))?
        .join("snapshots");
    save_snapshot_bytes(&dir, &device_name, &captured_at, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg() -> Vec<u8> {
        vec![0xFF, 0xD8, 0x01, 0x02, 0xFF, 0xD9]
    }

    #[test]
    fn sanitize_stem_removes_path_characters() {
        assert_eq!(sanitize_stem("前门/../../evil"), "前门_______evil");
        assert_eq!(sanitize_stem("   "), "device");
    }

    #[test]
    fn snapshot_filename_contains_device_and_time() {
        let name = snapshot_filename("前门", "2026-11-29 10:01:02");
        assert_eq!(name, "前门-2026-11-29-10-01-02.jpg");
    }

    #[test]
    fn rejects_incomplete_jpeg() {
        assert!(validate_jpeg(&[0xFF, 0xD8, 0x00]).is_err());
        assert!(validate_jpeg(&[0xFF, 0x00, 0xFF, 0xD9]).is_err());
        assert!(validate_jpeg(&jpeg()).is_ok());
    }

    #[test]
    fn decodes_data_url_and_reports_no_frame() {
        let encoded = STANDARD.encode(jpeg());
        assert_eq!(decode_frame_base64(&format!("data:image/jpeg;base64,{encoded}")).unwrap(), jpeg());
        assert!(decode_frame_base64("").unwrap_err().starts_with("no_frame"));
    }

    #[test]
    fn saves_without_overwriting_same_name() {
        let dir = std::env::temp_dir().join(format!("qs-snapshot-test-{}", uuid::Uuid::new_v4()));
        let first = save_snapshot_bytes(&dir, "前门", "2026-11-29 10:01:02", &jpeg()).unwrap();
        let second = save_snapshot_bytes(&dir, "前门", "2026-11-29 10:01:02", &jpeg()).unwrap();
        assert_ne!(first.path, second.path);
        assert_eq!(first.bytes, 6);
        assert!(Path::new(&first.path).exists());
        fs::remove_dir_all(&dir).ok();
    }
}
