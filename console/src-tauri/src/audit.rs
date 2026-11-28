use chrono::{Local, SecondsFormat};
use regex::Regex;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use tauri::{AppHandle, Manager, State};

const DB_FILE: &str = "quietsentry.db";
const SCHEMA_VERSION: i64 = 1;

static SIX_DIGITS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b\d{6}\b").expect("six digits"));
static AUTH_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(authorization)(\s*[:=]\s*)(["']?)((?:bearer|basic)\s+)?([^"'\s,;]+)"#)
        .expect("authorization value")
});
static SECRET_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(pairing[_-]?code|recovery[_-]?code|invite[_-]?token|token|secret|password|配对码|恢复码|邀请令牌)(\s*[:=]\s*)(["']?)([^"'\s,;]+)"#,
    )
    .expect("secret value")
});

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AuditRecord {
    pub id: i64,
    pub occurred_at: String,
    pub actor: String,
    pub action: String,
    pub result: String,
    pub detail: Option<String>,
    pub redacted: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AuditStoreInfo {
    pub path: String,
    pub schema_version: i64,
    pub record_count: i64,
}

pub struct AuditStore {
    connection: Mutex<Connection>,
    path: PathBuf,
}

impl AuditStore {
    pub fn open(app: &AppHandle) -> Result<Self, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法确定应用数据目录：{error}"))?;
        fs::create_dir_all(&data_dir).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
        Self::open_at(&data_dir.join(DB_FILE))
    }

    pub fn open_at(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("无法创建数据库目录：{error}"))?;
        }

        let connection = Connection::open(path).map_err(|error| format!("无法打开 SQLite：{error}"))?;
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(|error| format!("无法启用 WAL：{error}"))?;
        connection
            .pragma_update(None, "synchronous", "NORMAL")
            .map_err(|error| format!("无法设置 synchronous：{error}"))?;
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .map_err(|error| format!("无法启用外键：{error}"))?;

        let store = Self {
            connection: Mutex::new(connection),
            path: path.to_path_buf(),
        };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), String> {
        let connection = self.lock()?;
        connection
            .execute_batch(
                r#"
                CREATE TABLE IF NOT EXISTS app_meta (
                    key TEXT PRIMARY KEY NOT NULL,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    occurred_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    action TEXT NOT NULL,
                    result TEXT NOT NULL,
                    detail TEXT,
                    redacted INTEGER NOT NULL DEFAULT 1
                );

                CREATE INDEX IF NOT EXISTS idx_audit_log_occurred_at
                    ON audit_log (occurred_at DESC);
                CREATE INDEX IF NOT EXISTS idx_audit_log_action
                    ON audit_log (action);
                "#,
            )
            .map_err(|error| format!("无法初始化数据库表：{error}"))?;

        connection
            .execute(
                "INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', ?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![SCHEMA_VERSION.to_string(), now_iso()],
            )
            .map_err(|error| format!("无法写入 schema_version：{error}"))?;
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "SQLite 连接已损坏".to_string())
    }

    pub fn append(&self, actor: &str, action: &str, result: &str, detail: Option<&str>) -> Result<AuditRecord, String> {
        let raw_action = sanitize(action, 160);
        let raw_result = sanitize(result, 160);
        let raw_detail = detail.map(|value| sanitize(value, 600));
        let action = redact_text(&raw_action);
        let result = redact_text(&raw_result);
        let detail = raw_detail.as_deref().map(redact_text);
        let redacted = action != raw_action
            || result != raw_result
            || detail.as_deref() != raw_detail.as_deref();
        let occurred_at = now_iso();

        let connection = self.lock()?;
        connection
            .execute(
                "INSERT INTO audit_log (occurred_at, actor, action, result, detail, redacted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    occurred_at,
                    sanitize(actor, 80),
                    action,
                    result,
                    detail,
                    if redacted { 1 } else { 0 }
                ],
            )
            .map_err(|error| format!("无法写入审计日志：{error}"))?;
        let id = connection.last_insert_rowid();

        Ok(AuditRecord {
            id,
            occurred_at,
            actor: actor.to_string(),
            action,
            result,
            detail,
            redacted,
        })
    }

    pub fn list(&self, limit: u32) -> Result<Vec<AuditRecord>, String> {
        let limit = limit.clamp(1, 500);
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(
                "SELECT id, occurred_at, actor, action, result, detail, redacted
                 FROM audit_log ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|error| format!("无法读取审计日志：{error}"))?;
        let rows = statement
            .query_map(params![limit], |row| {
                Ok(AuditRecord {
                    id: row.get(0)?,
                    occurred_at: row.get(1)?,
                    actor: row.get(2)?,
                    action: row.get(3)?,
                    result: row.get(4)?,
                    detail: row.get(5)?,
                    redacted: row.get::<_, i64>(6)? != 0,
                })
            })
            .map_err(|error| format!("无法查询审计日志：{error}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析审计日志：{error}"))
    }

    pub fn export_text(&self) -> Result<String, String> {
        let records = self.list(500)?;
        let mut lines = vec!["时间 | 操作 | 结果 | 详情".to_string()];
        for record in records.iter().rev() {
            lines.push(format!(
                "{} | {} | {} | {}",
                record.occurred_at,
                record.action.replace('|', "/"),
                record.result.replace('|', "/"),
                record.detail.as_deref().unwrap_or("").replace('|', "/")
            ));
        }
        Ok(lines.join("\n"))
    }

    pub fn info(&self) -> Result<AuditStoreInfo, String> {
        let connection = self.lock()?;
        let record_count = connection
            .query_row("SELECT COUNT(*) FROM audit_log", [], |row| row.get(0))
            .map_err(|error| format!("无法统计审计日志：{error}"))?;
        Ok(AuditStoreInfo {
            path: self.path.to_string_lossy().to_string(),
            schema_version: SCHEMA_VERSION,
            record_count,
        })
    }
}

fn now_iso() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}

fn sanitize(value: &str, max_chars: usize) -> String {
    let mut clean = value.replace('\r', " ").replace('\n', " ");
    if clean.chars().count() > max_chars {
        clean = clean.chars().take(max_chars).collect();
    }
    clean.trim().to_string()
}

pub fn redact_text(value: &str) -> String {
    let masked_auth = AUTH_VALUE.replace_all(value, "$1$2$3[REDACTED]");
    let masked_secrets = SECRET_VALUE.replace_all(&masked_auth, "$1$2$3[REDACTED]");
    SIX_DIGITS.replace_all(&masked_secrets, "******").to_string()
}

#[tauri::command]
pub fn audit_append(
    store: State<'_, AuditStore>,
    action: String,
    result: String,
    detail: Option<String>,
) -> Result<AuditRecord, String> {
    store.append("local-user", &action, &result, detail.as_deref())
}

#[tauri::command]
pub fn audit_list(store: State<'_, AuditStore>, limit: Option<u32>) -> Result<Vec<AuditRecord>, String> {
    store.list(limit.unwrap_or(100))
}

#[tauri::command]
pub fn audit_export(store: State<'_, AuditStore>) -> Result<String, String> {
    store.export_text()
}

#[tauri::command]
pub fn audit_store_info(store: State<'_, AuditStore>) -> Result<AuditStoreInfo, String> {
    store.info()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (AuditStore, PathBuf) {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let path = std::env::temp_dir().join(format!(
            "quietsentry-audit-test-{}-{}.db",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_file(&path);
        let store = AuditStore::open_at(&path).expect("open store");
        (store, path)
    }

    #[test]
    fn creates_database_and_records_audit() {
        let (store, path) = temp_store();
        let record = store
            .append("local-user", "配对设备", "成功", Some("host=192.168.1.42"))
            .expect("append");
        assert!(record.id > 0);
        assert!(path.exists());
        let records = store.list(10).expect("list");
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].action, "配对设备");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn redacts_pairing_code_token_and_six_digits() {
        let text = redact_text("配对码: 123456 token=abc123 Authorization: Bearer xyz 192.168.1.42");
        assert!(!text.contains("123456"), "{text}");
        assert!(!text.contains("abc123"), "{text}");
        assert!(!text.contains("Bearer xyz"), "{text}");
        assert!(text.contains("192.168.1.42"), "{text}");
    }

    #[test]
    fn export_contains_header_and_redacted_rows() {
        let (store, path) = temp_store();
        store
            .append("local-user", "配对设备", "成功", Some("配对码 654321"))
            .expect("append");
        let exported = store.export_text().expect("export");
        assert!(exported.starts_with("时间 | 操作 | 结果 | 详情"));
        assert!(!exported.contains("654321"));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn action_and_result_are_redacted_too() {
        let (store, path) = temp_store();
        let record = store
            .append("local-user", "配对码 123456", "失败 token=abc123", None)
            .expect("append");
        assert!(!record.action.contains("123456"), "{}", record.action);
        assert!(!record.result.contains("abc123"), "{}", record.result);
        assert!(record.redacted);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn list_limit_is_clamped() {
        let (store, path) = temp_store();
        for index in 0..5 {
            store.append("local-user", &format!("动作 {index}"), "成功", None).expect("append");
        }
        assert_eq!(store.list(0).expect("list").len(), 1);
        assert_eq!(store.list(500).expect("list").len(), 5);
        let _ = fs::remove_file(path);
    }
}
