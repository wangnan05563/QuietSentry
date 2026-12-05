use std::process::Command;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use p256::elliptic_curve::rand_core::OsRng;
use p256::pkcs8::EncodePublicKey;
use p256::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::credentials;

const IDENTITY_ID: &str = "console-pair-identity";
const CURL_TIMEOUT_SECS: u64 = 10;

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub tls_port: u16,
    #[serde(default)]
    pub tls_fingerprint: String,
    #[serde(default)]
    pub has_owner: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub battery: i32,
    #[serde(default)]
    pub charging: bool,
    #[serde(default)]
    pub thermal: i32,
    #[serde(default)]
    pub storage_free_mb: i64,
    #[serde(default)]
    pub watching: i32,
    #[serde(default)]
    pub max_viewers: i32,
    #[serde(default)]
    pub grants: i32,
    #[serde(default)]
    pub live: bool,
    #[serde(default)]
    pub frame_cached: bool,
    #[serde(default)]
    pub heartbeat_at: i64,
    #[serde(default)]
    pub throttled: bool,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub masked: bool,
    #[serde(default)]
    pub bitrate_kbps: i32,
    #[serde(default)]
    pub integration: bool,
    #[serde(default)]
    pub stopped_reason: String,
    #[serde(default)]
    pub server_time: i64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PairResult {
    pub credential_id: String,
    pub device_id: String,
    pub name: String,
    pub model: String,
    pub app_version: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub role: String,
    pub status: DeviceStatus,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FrameResult {
    pub jpeg_base64: String,
    pub byte_length: usize,
    pub captured_at: String,
    pub status: DeviceStatus,
}

fn normalize_host(host: &str) -> Result<String, String> {
    let host = host.trim().trim_end_matches('/');
    let host = host
        .strip_prefix("https://")
        .or_else(|| host.strip_prefix("http://"))
        .unwrap_or(host);
    // 只接受主机名/IP，避免把用户输入直接拼成任意 URL。
    if host.is_empty()
        || host.len() > 253
        || !host
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_' | ':'))
    {
        return Err("设备地址不合法：只允许 IP、主机名和端口由独立字段填写".to_string());
    }
    Ok(host.to_string())
}

fn base_url(host: &str, port: u16) -> Result<String, String> {
    if port == 80 || port == 8080 {
        return Err("HTTP-only 端口不能接入：Console 只允许 HTTPS 与证书指纹 pin".to_string());
    }
    let host = normalize_host(host)?;
    Ok(format!("https://{host}:{port}"))
}

fn credential_id(host: &str, port: u16) -> String {
    let safe: String = format!("{host}-{port}")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '-'
            }
        })
        .collect();
    format!("real-{safe}")
}

fn curl_command() -> Command {
    // Windows 10/11 自带 curl；显式回退到 System32，避免 PATH 被裁剪。
    let system = std::path::Path::new(r"C:\Windows\System32\curl.exe");
    let mut command = if system.exists() {
        Command::new(system)
    } else {
        Command::new("curl.exe")
    };
    // GUI 进程没有控制台；不隐藏子进程会为每条拉流/快照弹出一个黑窗。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn base_curl_args() -> Vec<String> {
    vec![
        "--silent".to_string(),
        "--show-error".to_string(),
        "--fail-with-body".to_string(),
        "--insecure".to_string(),
        "--connect-timeout".to_string(),
        "3".to_string(),
        "--max-time".to_string(),
        CURL_TIMEOUT_SECS.to_string(),
    ]
}

fn run_curl(mut command: Command, label: &str) -> Result<std::process::Output, String> {
    let output = command
        .output()
        .map_err(|error| format!("{label}失败：无法启动 curl（{error}）"))?;
    if !output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let body = if !stdout.is_empty() { stdout } else { stderr };
        return Err(format!("{label}失败：{}", truncate(&body, 240)));
    }
    Ok(output)
}

fn truncate(input: &str, max: usize) -> String {
    if input.chars().count() <= max {
        return input.to_string();
    }
    input.chars().take(max).collect::<String>() + "…"
}

fn parse_json<T: for<'de> Deserialize<'de>>(bytes: &[u8], label: &str) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|error| format!("{label}返回非预期 JSON：{error}"))
}

fn identity_secret() -> Result<SecretKey, String> {
    if let Some(encoded) = credentials::read_device_token(IDENTITY_ID)? {
        let bytes = STANDARD
            .decode(encoded.trim())
            .map_err(|error| format!("本机配对身份损坏：{error}"))?;
        return SecretKey::from_slice(&bytes)
            .map_err(|error| format!("本机配对身份不是 P-256 私钥：{error}"));
    }
    let secret = SecretKey::random(&mut OsRng);
    let encoded = STANDARD.encode(secret.to_bytes());
    credentials::store_device_token(IDENTITY_ID, &encoded)
        .map_err(|error| format!("保存本机配对身份失败：{error}"))?;
    Ok(secret)
}

fn public_key_base64() -> Result<String, String> {
    let secret = identity_secret()?;
    let der = secret
        .public_key()
        .to_public_key_der()
        .map_err(|error| format!("导出 P-256 公钥失败：{error}"))?;
    Ok(STANDARD.encode(der.as_bytes()))
}

fn normalize_fingerprint(input: &str) -> String {
    input
        .trim()
        .trim_start_matches("SHA256:")
        .trim_start_matches("sha256:")
        .chars()
        .filter(|ch| ch.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_uppercase()
}

fn fingerprint_matches(expected: &str, actual: &str) -> bool {
    let expected = normalize_fingerprint(expected);
    let actual = normalize_fingerprint(actual);
    if expected.is_empty() || actual.is_empty() {
        return true;
    }
    if expected == actual {
        return true;
    }
    // Android 端显示的是短指纹（8 字节），证书 pin 可能是完整 SHA-256；
    // 两者至少比较 16 个十六进制字符，避免长短格式差异把正确设备判错。
    let expected_short: String = expected.chars().take(16).collect();
    let actual_short: String = actual.chars().take(16).collect();
    expected_short == actual_short && expected_short.len() == 16
}

fn fetch_info(base: &str) -> Result<DeviceInfo, String> {
    let mut command = curl_command();
    command.args(base_curl_args());
    command.arg(format!("{base}/api/info"));
    let output = run_curl(command, "读取 /api/info")?;
    parse_json::<DeviceInfo>(&output.stdout, "/api/info")
}

fn token_config(token: &str) -> Result<std::path::PathBuf, String> {
    let path = std::env::temp_dir().join(format!("qs-curl-{}.cfg", uuid::Uuid::new_v4()));
    let safe_token = token.replace(['"', '\n', '\r'], "");
    let content = format!("header = \"x-auth-token: {safe_token}\"\n");
    std::fs::write(&path, content).map_err(|error| format!("写入临时 curl 配置失败：{error}"))?;
    Ok(path)
}

fn curl_with_token(base: &str, path: &str, token: &str, extra: &[String]) -> Result<Vec<u8>, String> {
    let config = token_config(token)?;
    let mut command = curl_command();
    command.args(base_curl_args());
    command.arg("--config").arg(&config);
    command.args(extra);
    command.arg(format!("{base}{path}"));
    let result = run_curl(command, path);
    let _ = std::fs::remove_file(&config);
    result.map(|output| output.stdout)
}

fn fetch_status(base: &str, token: &str) -> Result<DeviceStatus, String> {
    let bytes = curl_with_token(base, "/api/status", token, &[])?;
    parse_json::<DeviceStatus>(&bytes, "/api/status")
}

fn pair_impl(host: String, port: u16, fingerprint: String, code: String) -> Result<PairResult, String> {
    if code.trim().is_empty() {
        return Err("配对码不能为空".to_string());
    }
    let base = base_url(&host, port)?;
    let info = fetch_info(&base)?;
    // Android 配对页把设备 id（75:D0:…）标成“设备指纹”，/api/info 的
    // tlsFingerprint 才是证书短指纹（E1:07:…）。两者都允许用户核对，
    // 但最终返回并保存的是证书指纹，避免把设备 id 当成 TLS pin。
    let matches_tls = fingerprint_matches(&fingerprint, &info.tls_fingerprint);
    let matches_device_id = {
        let expected = normalize_fingerprint(&fingerprint);
        let actual = normalize_fingerprint(&info.id);
        !expected.is_empty() && !actual.is_empty() && expected == actual
    };
    if !matches_tls && !matches_device_id {
        return Err(format!(
            "指纹不匹配：Console 输入 {}，设备证书短指纹 {}，设备 id {}。已中止，未发送配对码。",
            truncate(&fingerprint, 80),
            truncate(&info.tls_fingerprint, 80),
            truncate(&info.id, 80)
        ));
    }

    let public_key = public_key_base64()?;
    let body = json!({
        "publicKey": public_key,
        "code": code.trim(),
    });
    let mut command = curl_command();
    command.args(base_curl_args());
    command.arg("-H").arg("content-type: application/json");
    // 不把请求体从 stdin 喂给 curl：stdin 模式会退化为 chunked，
    // Android 侧只按 Content-Length 读取，容易出现“设备已配对但响应体为空”。
    command.arg("--data-binary").arg(body.to_string());
    command.arg(format!("{base}/api/pair"));
    let output = run_curl(command, "/api/pair")?;
    let paired: Value = parse_json(&output.stdout, "/api/pair")?;
    let token = paired
        .get("token")
        .and_then(Value::as_str)
        .ok_or_else(|| "设备配对响应缺少 token".to_string())?
        .to_string();
    let role = paired
        .get("role")
        .and_then(Value::as_str)
        .unwrap_or("member")
        .to_string();
    let credential_id = credential_id(&normalize_host(&host)?, port);
    credentials::store_device_token(&credential_id, &token)
        .map_err(|error| format!("配对成功但写入 Windows Credential Manager 失败：{error}"))?;
    let status = fetch_status(&base, &token).unwrap_or_default();

    Ok(PairResult {
        credential_id,
        device_id: info.id.clone(),
        name: if info.name.is_empty() {
            format!("Android 摄像头 {host}")
        } else {
            info.name.clone()
        },
        model: info.model,
        app_version: info.app_version,
        host: normalize_host(&host)?,
        port,
        fingerprint: if info.tls_fingerprint.is_empty() {
            fingerprint
        } else {
            info.tls_fingerprint
        },
        role,
        status,
    })
}

fn stored_token(host: &str, port: u16) -> Result<String, String> {
    let id = credential_id(&normalize_host(host)?, port);
    credentials::read_device_token(&id)?
        .ok_or_else(|| "本机没有该设备的配对令牌，请先完成真实配对".to_string())
}

fn status_impl(host: String, port: u16) -> Result<DeviceStatus, String> {
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    fetch_status(&base, &token)
}

fn frame_impl(host: String, port: u16) -> Result<FrameResult, String> {
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    let status = fetch_status(&base, &token)?;
    let bytes = curl_with_token(&base, "/api/snapshot", &token, &[])?;
    if bytes.first() == Some(&b'{') {
        let value = String::from_utf8_lossy(&bytes);
        return Err(format!("设备未返回 JPEG：{}", truncate(&value, 200)));
    }
    if bytes.is_empty() {
        return Err("设备返回空快照（可能尚未产生首帧）".to_string());
    }
    Ok(FrameResult {
        byte_length: bytes.len(),
        jpeg_base64: STANDARD.encode(&bytes),
        captured_at: chrono::Utc::now().to_rfc3339(),
        status,
    })
}

fn events_impl(host: String, port: u16, limit: u16, since: Option<i64>) -> Result<Value, String> {
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    // since 走设备端的时间游标（occurredAt 毫秒），只追加新事件；
    // 不传或 <=0 时退化为“最近 N 条”，用于首次填充。
    let mut path = format!("/api/events?limit={}", limit.clamp(1, 50));
    if let Some(since) = since.filter(|value| *value > 0) {
        path.push_str(&format!("&since={since}"));
    }
    let bytes = curl_with_token(&base, &path, &token, &[])?;
    parse_json::<Value>(&bytes, "/api/events")
}

fn remove_impl(host: String, port: u16) -> Result<bool, String> {
    let id = credential_id(&normalize_host(&host)?, port);
    credentials::remove_device_token(&id)
}

/// MJPEG 拉流用的 curl 命令：复用配对令牌与自签证书策略。
/// 基础参数带 `--max-time 10`（单次请求防挂死），长连接必须就地覆盖为 0，
/// 否则每 10 秒就会被 curl 主动断开、退避重连永远拿不到连续帧。
pub(crate) fn live_curl_command(
    host: &str,
    port: u16,
    quality: &str,
) -> Result<(Command, std::path::PathBuf), String> {
    let quality = match quality {
        // auto 由设备端决定起手码流并在写入过慢时单向降级：
        // 热降载时子码流会停止产帧，固定 sub 会「连上但永远没有帧」。
        "main" | "sub" | "auto" => quality,
        _ => return Err("码流只能是 main、sub 或 auto".to_string()),
    };
    let base = base_url(host, port)?;
    let token = stored_token(host, port)?;
    let config = token_config(&token)?;
    let mut command = curl_command();
    command.args(base_curl_args());
    command.arg("--no-buffer");
    command.arg("--max-time").arg("0");
    command.arg("--config").arg(&config);
    command.arg(format!("{base}/api/live?quality={quality}"));
    Ok((command, config))
}

#[tauri::command]
pub async fn real_device_pair(
    host: String,
    port: u16,
    fingerprint: String,
    code: String,
) -> Result<PairResult, String> {
    tauri::async_runtime::spawn_blocking(move || pair_impl(host, port, fingerprint, code))
        .await
        .map_err(|error| format!("配对任务异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_status(host: String, port: u16) -> Result<DeviceStatus, String> {
    tauri::async_runtime::spawn_blocking(move || status_impl(host, port))
        .await
        .map_err(|error| format!("状态任务异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_frame(host: String, port: u16) -> Result<FrameResult, String> {
    tauri::async_runtime::spawn_blocking(move || frame_impl(host, port))
        .await
        .map_err(|error| format!("取帧任务异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_events(host: String, port: u16, limit: u16, since: Option<i64>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || events_impl(host, port, limit, since))
        .await
        .map_err(|error| format!("事件任务异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_remove(host: String, port: u16) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || remove_impl(host, port))
        .await
        .map_err(|error| format!("移除配对凭据异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_info(host: String, port: u16) -> Result<DeviceInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = base_url(&host, port)?;
        fetch_info(&base)
    })
    .await
    .map_err(|error| format!("读取设备信息异常：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手工联调入口：
    /// $env:QS_DEVICE_HOST="127.0.0.1"; $env:QS_DEVICE_PORT="18444";
    /// $env:QS_PAIR_CODE="123456"; $env:QS_FINGERPRINT="E1:07:…";
    /// cargo test real_device_live_pair -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_device_live_pair() {
        let host = std::env::var("QS_DEVICE_HOST").expect("QS_DEVICE_HOST");
        let port: u16 = std::env::var("QS_DEVICE_PORT")
            .expect("QS_DEVICE_PORT")
            .parse()
            .expect("port");
        let code = std::env::var("QS_PAIR_CODE").unwrap_or_default();
        let fingerprint = std::env::var("QS_FINGERPRINT").unwrap_or_default();
        let paired = if let Ok(token) = std::env::var("QS_TOKEN") {
            let credential_id = credential_id(&host, port);
            credentials::store_device_token(&credential_id, &token).expect("store token");
            println!("token injected: credential_id={credential_id}");
            None
        } else {
            Some(pair_impl(host.clone(), port, fingerprint, code).expect("pair"))
        };
        if let Some(paired) = &paired {
            println!(
                "paired: name={} role={} id={} fp={} mode={} grants={}",
                paired.name, paired.role, paired.device_id, paired.fingerprint, paired.status.mode, paired.status.grants
            );
        }
        let frame = frame_impl(host, port).expect("frame");
        println!(
            "frame: bytes={} mode={} cached={} stopped={}",
            frame.byte_length, frame.status.mode, frame.status.frame_cached, frame.status.stopped_reason
        );
        assert!(frame.byte_length > 1024, "JPEG too small");
    }
}
