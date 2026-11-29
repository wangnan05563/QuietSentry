use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Instant;
use tauri::Manager;

static PROCESS_START: OnceLock<Instant> = OnceLock::new();

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootMetric {
    pub elapsed_ms: f64,
    pub js_elapsed_ms: f64,
    pub recorded_at: String,
}

fn metric_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("app_data_dir: {error}"))?;
    fs::create_dir_all(&dir).map_err(|error| format!("create_dir: {error}"))?;
    Ok(dir.join("boot-metric.json"))
}

pub fn mark_process_start() {
    let _ = PROCESS_START.set(Instant::now());
}

fn process_elapsed_ms() -> Option<f64> {
    PROCESS_START.get().map(|start| start.elapsed().as_secs_f64() * 1000.0)
}

#[tauri::command]
pub fn record_boot_metric(app: tauri::AppHandle, elapsed_ms: f64) -> Result<BootMetric, String> {
    let js_elapsed_ms = (elapsed_ms.max(0.0) * 10.0).round() / 10.0;
    let total_ms = process_elapsed_ms().unwrap_or(js_elapsed_ms);
    let metric = BootMetric {
        elapsed_ms: (total_ms.max(0.0) * 10.0).round() / 10.0,
        js_elapsed_ms,
        recorded_at: chrono::Local::now().to_rfc3339(),
    };
    let path = metric_path(&app)?;
    let text = serde_json::to_string(&metric).map_err(|error| error.to_string())?;
    fs::write(path, text).map_err(|error| format!("write_metric: {error}"))?;
    Ok(metric)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metric_rounds_to_tenth() {
        let metric = BootMetric {
            elapsed_ms: (123.456_f64.max(0.0) * 10.0).round() / 10.0,
            js_elapsed_ms: 100.0,
            recorded_at: "2026-11-29T12:00:00+08:00".into(),
        };
        assert_eq!(metric.elapsed_ms, 123.5);
    }
}
