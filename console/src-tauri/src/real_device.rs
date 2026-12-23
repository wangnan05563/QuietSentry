use std::fs;
use std::path::PathBuf;
use std::process::Command;

use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

/// 镜头与变焦能力（PRD §5.2 `camera` 对象，兼容旧设备整段缺失）。
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CameraCapabilities {
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub lens: String,
    #[serde(default)]
    pub lenses: Vec<String>,
    #[serde(default)]
    pub can_switch: bool,
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default = "default_zoom_min")]
    pub zoom_min: f64,
    #[serde(default = "default_zoom_max")]
    pub zoom_max: f64,
    #[serde(default)]
    pub zoom_supported: bool,
    #[serde(default)]
    pub zoom_steps: Vec<f64>,
}

fn default_zoom() -> f64 {
    1.0
}
fn default_zoom_min() -> f64 {
    1.0
}
fn default_zoom_max() -> f64 {
    4.0
}

impl Default for CameraCapabilities {
    fn default() -> Self {
        Self {
            running: false,
            lens: String::new(),
            lenses: Vec::new(),
            can_switch: false,
            zoom: default_zoom(),
            zoom_min: default_zoom_min(),
            zoom_max: default_zoom_max(),
            zoom_supported: false,
            zoom_steps: Vec::new(),
        }
    }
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
    pub version: String,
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
    pub last_event_at: i64,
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
    pub camera: CameraCapabilities,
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

/// 已落盘的设备片段。页面只拿到本地缓存路径，配对令牌仍留在 Rust 侧。
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClipResult {
    pub file_path: String,
    pub byte_length: u64,
    pub content_type: String,
    pub part: String,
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

/// 基础参数不含 `--insecure`：所有带令牌的请求必须由 `apply_pin` 显式附加证书 pin
/// （`--pinnedpubkey`，真实 TLS 公钥 pin，NFR-PCM-S2）。没有 pin 就不发请求。
fn base_curl_args() -> Vec<String> {
    vec![
        "--silent".to_string(),
        "--show-error".to_string(),
        "--fail-with-body".to_string(),
        "--connect-timeout".to_string(),
        "3".to_string(),
        "--max-time".to_string(),
        CURL_TIMEOUT_SECS.to_string(),
    ]
}

/// 给 curl 命令附加真实证书 pin。
///
/// 设备证书是自签名的（安卓 `TlsIdentity` 现场生成、不链到任何系统 CA），若保留 CA 链校验
/// Windows schannel 会直接报 `SEC_E_UNTRUSTED_ROOT`，请求根本到不了 pin 比对环节。
/// `--insecure` 在这里只关闭 CA 链/主机名校验，信任来源完全由 `--pinnedpubkey` 承担：
/// 叶子证书 SPKI 的 SHA-256 必须与已保存的完整指纹逐字节一致，否则 curl 在握手阶段失败
/// （`pc_camera_server::tests::node_api_contract_end_to_end` 用错误 pin 断言 curl 无 HTTP 响应）。
fn apply_pin(command: &mut Command, fingerprint: &str) -> Result<(), String> {
    let pin = crate::cert_pin::pinned_pubkey_value(fingerprint)?;
    command.arg("--insecure");
    command.arg("--pinnedpubkey").arg(pin);
    Ok(())
}

fn pin_storage_id(host: &str, port: u16) -> String {
    format!("pin-{}", credential_id(host, port))
}

fn store_device_pin(host: &str, port: u16, fingerprint: &str) -> Result<String, String> {
    let normalized = crate::cert_pin::normalize_pin_fingerprint(fingerprint)?;
    let id = pin_storage_id(host, port);
    credentials::store_device_token(&id, &normalized)
        .map_err(|error| format!("保存 TLS 证书 pin 失败：{error}"))?;
    Ok(normalized)
}

fn stored_fingerprint(host: &str, port: u16) -> Result<String, String> {
    let id = pin_storage_id(host, port);
    let stored = credentials::read_device_token(&id)?
        .ok_or_else(|| "该设备缺少已固定的 TLS 证书 pin，请重新配对后再连接".to_string())?;
    crate::cert_pin::normalize_pin_fingerprint(&stored)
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

/// 配对引导阶段用于「抓取真实握手证书」的临时校验器。
///
/// 安卓值守端 `/api/info.tlsFingerprint` 只返回 8 字节短指纹（SHA-256(SPKI) 前 8 字节，
/// 见 Android `CryptoBox.fingerprint` / `TlsIdentity.material`），而 `curl --pinnedpubkey`
/// 需要完整 SHA-256。因此当设备自报短指纹时，对设备 TLS 端口做一次真实握手，取叶子证书
/// 计算 SPKI 全量 SHA-256，并核对前缀与设备自报短指纹一致后才写 pin（见 `resolve_full_pin`）。
/// 该校验器本身不做信任判断，绝不可用于任何带令牌请求。
#[derive(Debug)]
struct BootstrapCertCapture {
    leaf: Arc<Mutex<Option<Vec<u8>>>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl rustls::client::danger::ServerCertVerifier for BootstrapCertCapture {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let mut slot = self
            .leaf
            .lock()
            .map_err(|_| rustls::Error::General("证书捕获锁失效".to_string()))?;
        *slot = Some(end_entity.as_ref().to_vec());
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// 读取 DER TLV 头：返回 (tag, value 起始偏移, TLV 结束偏移)。
fn read_der_tlv(data: &[u8], start: usize) -> Result<(u8, usize, usize), String> {
    if start + 2 > data.len() {
        return Err("DER 数据长度不足".to_string());
    }
    let tag = data[start];
    let len_byte = data[start + 1];
    let (len, header) = if len_byte & 0x80 == 0 {
        (len_byte as usize, 2usize)
    } else {
        let count = (len_byte & 0x7f) as usize;
        if count == 0 || count > 4 || start + 2 + count > data.len() {
            return Err("DER 长度字段非法".to_string());
        }
        let mut len = 0usize;
        for index in 0..count {
            len = (len << 8) | data[start + 2 + index] as usize;
        }
        (len, 2 + count)
    };
    let end = start
        .checked_add(header)
        .and_then(|value| value.checked_add(len))
        .ok_or_else(|| "DER 长度溢出".to_string())?;
    if end > data.len() {
        return Err("DER 长度超出数据范围".to_string());
    }
    Ok((tag, start + header, end))
}

/// 从 X.509 Certificate DER 中截取 SubjectPublicKeyInfo 的完整 TLV（含 tag + length + value）。
/// 结构：Certificate SEQUENCE → tbsCertificate SEQUENCE → [可选 [0] version] → serialNumber、
/// signature、issuer、validity、subject、subjectPublicKeyInfo。
pub(crate) fn spki_der_from_certificate(cert_der: &[u8]) -> Result<Vec<u8>, String> {
    let (cert_tag, cert_body, _) = read_der_tlv(cert_der, 0)?;
    if cert_tag != 0x30 {
        return Err("证书不是 DER SEQUENCE".to_string());
    }
    let (tbs_tag, tbs_body, tbs_end) = read_der_tlv(cert_der, cert_body)?;
    if tbs_tag != 0x30 {
        return Err("tbsCertificate 不是 DER SEQUENCE".to_string());
    }
    let mut cursor = tbs_body;
    let mut fields: Vec<(u8, usize, usize)> = Vec::new();
    while cursor < tbs_end {
        let (tag, _value_start, end) = read_der_tlv(cert_der, cursor)?;
        fields.push((tag, cursor, end));
        cursor = end;
    }
    let mut index = 0usize;
    if fields.first().map(|field| field.0) == Some(0xA0) {
        // 显式 [0] EXPLICIT version（v2/v3 证书）
        index = 1;
    }
    // v1 证书字段：serialNumber(0) signature(1) issuer(2) validity(3) subject(4) spki(5)
    let (tag, start, end) = *fields
        .get(index + 5)
        .ok_or_else(|| "证书缺少 subjectPublicKeyInfo".to_string())?;
    if tag != 0x30 {
        return Err("subjectPublicKeyInfo 不是 DER SEQUENCE".to_string());
    }
    Ok(cert_der[start..end].to_vec())
}

/// SPKI 的完整 SHA-256，大写冒号十六进制（32 字节 → 64 位 hex），与 `pc_camera_server`
/// 的 `tls_fingerprint_from_spki` 同口径，可直接用作 curl `--pinnedpubkey "sha256//<base64>"` 来源。
pub(crate) fn spki_fingerprint_colon_hex(cert_der: &[u8]) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let spki = spki_der_from_certificate(cert_der)?;
    let digest = Sha256::digest(&spki);
    Ok(digest
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":"))
}

/// 对设备 TLS 端口做一次真实握手并返回叶子证书 DER（仅用于补全短指纹，不携带任何令牌）。
fn fetch_handshake_certificate(host: &str, port: u16) -> Result<Vec<u8>, String> {
    use std::net::ToSocketAddrs;

    let addr = (host, port)
        .to_socket_addrs()
        .map_err(|error| format!("解析设备地址失败：{error}"))?
        .next()
        .ok_or_else(|| "设备地址无法解析".to_string())?;
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))
        .map_err(|error| format!("连接设备 TLS 端口失败：{error}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let leaf: Arc<Mutex<Option<Vec<u8>>>> = Arc::new(Mutex::new(None));
    let verifier = Arc::new(BootstrapCertCapture {
        leaf: leaf.clone(),
        provider: provider.clone(),
    });
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| format!("TLS 配置失败：{error}"))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    let server_name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|error| format!("TLS 服务器名无效：{error}"))?;
    let connection = rustls::ClientConnection::new(Arc::new(config), server_name)
        .map_err(|error| format!("TLS 连接初始化失败：{error}"))?;
    let mut tls = rustls::StreamOwned::new(connection, stream);
    while tls.conn.is_handshaking() {
        tls.conn
            .complete_io(&mut tls.sock)
            .map_err(|error| format!("TLS 握手失败：{error}"))?;
    }
    let captured = leaf
        .lock()
        .map_err(|_| "证书捕获锁失效".to_string())?
        .clone();
    captured.ok_or_else(|| "TLS 握手未取得设备证书".to_string())
}

/// 由设备自报指纹（短 8 字节或完整 64 位均可）与实际握手证书推导可用于 `--pinnedpubkey` 的完整指纹。
/// 设备自报短指纹必须与握手证书 SPKI 指纹前 16 个十六进制字符一致，否则拒绝（防中间人替换证书）。
pub(crate) fn resolve_full_pin(declared_fingerprint: &str, peer_cert_der: &[u8]) -> Result<String, String> {
    let declared = normalize_fingerprint(declared_fingerprint);
    let full = spki_fingerprint_colon_hex(peer_cert_der)?;
    let full_hex = normalize_fingerprint(&full);
    if declared.len() < 16 {
        return Err(format!(
            "设备自报指纹长度不足（{}），无法与握手证书核对：{}",
            declared.len() / 2,
            truncate(declared_fingerprint, 80)
        ));
    }
    if !full_hex.starts_with(&declared[..16]) {
        return Err(format!(
            "指纹不匹配：设备自报 {}，握手证书 SPKI 实际指纹 {}。已中止，未发送配对码。",
            truncate(declared_fingerprint, 80),
            full
        ));
    }
    crate::cert_pin::normalize_pin_fingerprint(&full)
}

/// 配对前引导读取 `/api/info`：该请求不携带任何令牌。
/// 设备证书尚未 pin（pin 值正是从此接口的 tlsFingerprint 获得），
/// 因此仅此一步允许 `--insecure`；拿到 tlsFingerprint 后所有带令牌请求都改用 `--pinnedpubkey`。
fn fetch_info_bootstrap(base: &str) -> Result<DeviceInfo, String> {
    let mut command = curl_command();
    command.args(base_curl_args());
    command.arg("--insecure");
    command.arg(format!("{base}/api/info"));
    let output = run_curl(command, "读取 /api/info")?;
    parse_json::<DeviceInfo>(&output.stdout, "/api/info")
}

/// 已 pin 场景下读取 `/api/info`（不携带令牌，但仍校验证书 pin）。
fn fetch_info_pinned(base: &str, fingerprint: &str) -> Result<DeviceInfo, String> {
    let mut command = curl_command();
    command.args(base_curl_args());
    apply_pin(&mut command, fingerprint)?;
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

fn curl_with_token(
    base: &str,
    path: &str,
    token: &str,
    fingerprint: &str,
    extra: &[String],
) -> Result<Vec<u8>, String> {
    let config = token_config(token)?;
    let mut command = curl_command();
    command.args(base_curl_args());
    apply_pin(&mut command, fingerprint)?;
    command.arg("--config").arg(&config);
    command.args(extra);
    command.arg(format!("{base}{path}"));
    let result = run_curl(command, path);
    let _ = std::fs::remove_file(&config);
    result.map(|output| output.stdout)
}

fn fetch_status(base: &str, token: &str, fingerprint: &str) -> Result<DeviceStatus, String> {
    let bytes = curl_with_token(base, "/api/status", token, fingerprint, &[])?;
    parse_json::<DeviceStatus>(&bytes, "/api/status")
}

/// 读取 `/api/camera` 镜头与变焦能力（P1 镜头/变焦 UI 消费；令牌与证书 pin 全程校验）。
pub(crate) fn fetch_camera(
    base: &str,
    token: &str,
    fingerprint: &str,
) -> Result<CameraCapabilities, String> {
    let bytes = curl_with_token(base, "/api/camera", token, fingerprint, &[])?;
    parse_json::<CameraCapabilities>(&bytes, "/api/camera")
}

fn camera_impl(host: String, port: u16) -> Result<CameraCapabilities, String> {
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    let fingerprint = stored_fingerprint(&host, port)?;
    fetch_camera(&base, &token, &fingerprint)
}

fn info_impl(host: String, port: u16) -> Result<DeviceInfo, String> {
    let base = base_url(&host, port)?;
    // 已配对设备严格校验证书 pin；首次探测（尚未保存 pin）才临时 --insecure 读取
    // /api/info 以取得 tlsFingerprint，随后配对与带令牌请求全部改用 --pinnedpubkey。
    match stored_fingerprint(&host, port) {
        Ok(pin) => fetch_info_pinned(&base, &pin),
        Err(_) => fetch_info_bootstrap(&base),
    }
}

fn pair_impl(host: String, port: u16, fingerprint: String, code: String) -> Result<PairResult, String> {
    if code.trim().is_empty() {
        return Err("配对码不能为空".to_string());
    }
    let base = base_url(&host, port)?;
    // 引导读取 /api/info 不携带令牌；拿到 tlsFingerprint 并核对后立刻建立真实证书 pin。
    let info = fetch_info_bootstrap(&base)?;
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

    // 指纹核对通过后才建立 pin；优先使用设备自报的完整 64 位 SHA-256。
    // 安卓值守端 /api/info.tlsFingerprint 只报 8 字节短指纹（PRD 16 §1.4 注明长度随实现），
    // 此时对设备做一次真实 TLS 握手取叶子证书，算 SPKI 全量 SHA-256，并核对前 8 字节与
    // 设备自报短指纹一致后才写 pin；不一致或握手失败一律中止（不退回 --insecure，也不发送配对码）。
    let pin_source = if info.tls_fingerprint.trim().is_empty() {
        fingerprint.clone()
    } else {
        info.tls_fingerprint.clone()
    };
    let pin = match crate::cert_pin::normalize_pin_fingerprint(&pin_source) {
        Ok(pin) => pin,
        Err(short_error) => {
            let host = normalize_host(&host)?;
            let peer_cert = fetch_handshake_certificate(&host, port).map_err(|error| {
                format!("{short_error}；尝试从 TLS 握手补全证书指纹失败：{error}；已中止配对，未向设备发送配对码")
            })?;
            resolve_full_pin(&pin_source, &peer_cert)?
        }
    };

    let public_key = public_key_base64()?;
    let body = json!({
        "publicKey": public_key,
        "code": code.trim(),
    });
    let mut command = curl_command();
    command.args(base_curl_args());
    apply_pin(&mut command, &pin)?;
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
    store_device_pin(&normalize_host(&host)?, port, &pin)?;
    let status = fetch_status(&base, &token, &pin).unwrap_or_default();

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
        fingerprint: pin,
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
    let fingerprint = stored_fingerprint(&host, port)?;
    fetch_status(&base, &token, &fingerprint)
}

/// 供连接监控运行时后台线程复用的单次状态探测入口。
pub(crate) fn probe_status_once(host: String, port: u16) -> Result<DeviceStatus, String> {
    status_impl(host, port)
}

fn frame_impl(host: String, port: u16) -> Result<FrameResult, String> {
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    let fingerprint = stored_fingerprint(&host, port)?;
    let status = fetch_status(&base, &token, &fingerprint)?;
    let bytes = curl_with_token(&base, "/api/snapshot", &token, &fingerprint, &[])?;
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
    let fingerprint = stored_fingerprint(&host, port)?;
    // since 走设备端的时间游标（occurredAt 毫秒），只追加新事件；
    // 不传或 <=0 时退化为“最近 N 条”，用于首次填充。
    let mut path = format!("/api/events?limit={}", limit.clamp(1, 50));
    if let Some(since) = since.filter(|value| *value > 0) {
        path.push_str(&format!("&since={since}"));
    }
    let bytes = curl_with_token(&base, &path, &token, &fingerprint, &[])?;
    parse_json::<Value>(&bytes, "/api/events")
}

/// 事件缩略图（AI 复核证据帧）：设备端 /api/thumbnail 返回 JPEG，
/// 由 Rust 侧带配对令牌取回并以 base64 交给 WebView，页面不接触令牌。
fn thumbnail_impl(host: String, port: u16, event_id: i64) -> Result<String, String> {
    if event_id <= 0 {
        return Err("事件 ID 无效".to_string());
    }
    const MAX_THUMBNAIL_BYTES: usize = 4 * 1024 * 1024;
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    let fingerprint = stored_fingerprint(&host, port)?;
    let bytes = curl_with_token(&base, &format!("/api/thumbnail?id={event_id}"), &token, &fingerprint, &[])?;
    if bytes.is_empty() {
        return Err("设备返回空缩略图（该事件可能没有截图）".to_string());
    }
    if bytes.len() > MAX_THUMBNAIL_BYTES {
        return Err(format!("缩略图过大（{} 字节）", bytes.len()));
    }
    if bytes.first() == Some(&b'{') {
        let value = String::from_utf8_lossy(&bytes);
        return Err(format!("设备未返回 JPEG：{}", truncate(&value, 200)));
    }
    Ok(STANDARD.encode(&bytes))
}

fn clip_cache_dir() -> PathBuf {
    std::env::temp_dir().join("quietsentry-clips")
}

fn normalize_clip_part(part: &str) -> Result<String, String> {
    match part.trim().to_ascii_lowercase().as_str() {
        "main" => Ok("main".to_string()),
        "prev" => Ok("prev".to_string()),
        _ => Err("片段类型只能是 main 或 prev".to_string()),
    }
}

fn header_value(headers: &str, name: &str) -> Option<String> {
    headers.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        if key.trim().eq_ignore_ascii_case(name) {
            Some(value.trim().to_string())
        } else {
            None
        }
    })
}

fn validate_mp4(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 1024 {
        return Err(format!("设备返回的片段过小（{} 字节）", bytes.len()));
    }
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return Err("设备返回的内容不是可识别的 MP4（缺少 ftyp 文件头）".to_string());
    }
    Ok(())
}

/// 把设备片段完整下载到本机临时缓存，再由 Tauri asset 协议按 Range 提供给 `<video>`。
/// 页面拿不到配对令牌，也不能直接访问设备 HTTPS；失败时保留 HTTP 状态与设备响应片段。
fn clip_impl(host: String, port: u16, event_id: i64, part: String) -> Result<ClipResult, String> {
    if event_id <= 0 {
        return Err("事件 ID 无效".to_string());
    }
    let part = normalize_clip_part(&part)?;
    let base = base_url(&host, port)?;
    let token = stored_token(&host, port)?;
    let fingerprint = stored_fingerprint(&host, port)?;
    let dir = clip_cache_dir();
    fs::create_dir_all(&dir).map_err(|error| format!("创建片段缓存目录失败：{error}"))?;

    let suffix = uuid::Uuid::new_v4();
    let body_path = dir.join(format!("event-{event_id}-{part}-{suffix}.mp4"));
    let header_path = dir.join(format!("event-{event_id}-{part}-{suffix}.headers"));
    let config = token_config(&token)?;

    let mut command = curl_command();
    command.args([
        "--silent",
        "--show-error",
        "--connect-timeout",
        "3",
        "--max-time",
        "120",
    ]);
    apply_pin(&mut command, &fingerprint)?;
    command.arg("--config").arg(&config);
    command.arg("--output").arg(&body_path);
    command.arg("--dump-header").arg(&header_path);
    command.arg("--write-out").arg("%{http_code}");
    command.arg(format!("{base}/api/clip?id={event_id}&part={part}"));

    let output = command
        .output()
        .map_err(|error| format!("读取片段失败：无法启动 curl（{error}）"));
    let _ = fs::remove_file(&config);

    let output = match output {
        Ok(output) => output,
        Err(error) => {
            let _ = fs::remove_file(&body_path);
            let _ = fs::remove_file(&header_path);
            return Err(error);
        }
    };

    let status = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<u16>()
        .unwrap_or(0);
    let headers = fs::read_to_string(&header_path).unwrap_or_default();
    let _ = fs::remove_file(&header_path);

    if !output.status.success() || !(200..=299).contains(&status) {
        let body = fs::read(&body_path).unwrap_or_default();
        let detail = if body.is_empty() {
            String::from_utf8_lossy(&output.stderr).trim().to_string()
        } else {
            String::from_utf8_lossy(&body).trim().to_string()
        };
        let _ = fs::remove_file(&body_path);
        let reason = if status == 0 {
            "设备未返回 HTTP 状态".to_string()
        } else {
            format!("设备返回 HTTP {status}")
        };
        return Err(format!("读取片段失败：{reason}；{}", truncate(&detail, 240)));
    }

    let bytes = match fs::read(&body_path) {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = fs::remove_file(&body_path);
            return Err(format!("读取片段缓存失败：{error}"));
        }
    };
    if let Err(error) = validate_mp4(&bytes) {
        let _ = fs::remove_file(&body_path);
        return Err(error);
    }

    let file_path = body_path.to_string_lossy().to_string();

    Ok(ClipResult {
        file_path,
        byte_length: bytes.len() as u64,
        content_type: header_value(&headers, "content-type").unwrap_or_else(|| "video/mp4".to_string()),
        part,
    })
}

fn cleanup_clips_impl(paths: Vec<String>) -> Result<usize, String> {
    let root = clip_cache_dir();
    let Ok(root) = fs::canonicalize(&root) else {
        return Ok(0);
    };
    let mut removed = 0;
    for raw in paths {
        let Ok(path) = fs::canonicalize(&raw) else {
            continue;
        };
        if path.starts_with(&root) && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

fn remove_impl(host: String, port: u16) -> Result<bool, String> {
    let normalized = normalize_host(&host)?;
    let id = credential_id(&normalized, port);
    let removed = credentials::remove_device_token(&id)?;
    let _ = credentials::remove_device_token(&pin_storage_id(&normalized, port))?;
    Ok(removed)
}

/// MJPEG 拉流用的 curl 命令：复用配对令牌与真实证书 pin。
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
    let fingerprint = stored_fingerprint(host, port)?;
    let config = token_config(&token)?;
    let mut command = curl_command();
    command.args(base_curl_args());
    apply_pin(&mut command, &fingerprint)?;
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
pub async fn real_device_thumbnail(host: String, port: u16, event_id: i64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || thumbnail_impl(host, port, event_id))
        .await
        .map_err(|error| format!("缩略图任务异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_clip(
    host: String,
    port: u16,
    event_id: i64,
    part: String,
) -> Result<ClipResult, String> {
    tauri::async_runtime::spawn_blocking(move || clip_impl(host, port, event_id, part))
        .await
        .map_err(|error| format!("片段任务异常：{error}"))?
}

#[tauri::command]
pub fn real_device_clip_cleanup(paths: Vec<String>) -> Result<usize, String> {
    cleanup_clips_impl(paths)
}#[tauri::command]
pub async fn real_device_remove(host: String, port: u16) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || remove_impl(host, port))
        .await
        .map_err(|error| format!("移除配对凭据异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_info(host: String, port: u16) -> Result<DeviceInfo, String> {
    tauri::async_runtime::spawn_blocking(move || info_impl(host, port))
        .await
        .map_err(|error| format!("读取设备信息异常：{error}"))?
}

#[tauri::command]
pub async fn real_device_camera(host: String, port: u16) -> Result<CameraCapabilities, String> {
    tauri::async_runtime::spawn_blocking(move || camera_impl(host, port))
        .await
        .map_err(|error| format!("读取镜头能力异常：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumbnail_rejects_invalid_event_id() {
        let err = thumbnail_impl("127.0.0.1".to_string(), 1, 0).unwrap_err();
        assert!(err.contains("事件 ID"));
    }

    #[test]
    fn device_status_parses_legacy_18_field_response_with_defaults() {
        // 旧设备响应没有 version / lastEventAt / camera，不得反序列化失败。
        let legacy = br#"{
            "mode":"guard","battery":88,"charging":true,"thermal":0,"storageFreeMb":4096,
            "watching":1,"maxViewers":5,"grants":2,"live":true,"frameCached":false,
            "heartbeatAt":1700000000000,"throttled":false,"paused":false,"masked":false,
            "bitrateKbps":320,"integration":false,"stoppedReason":"none","serverTime":1700000000500
        }"#;
        let status = parse_json::<DeviceStatus>(legacy, "/api/status").expect("legacy status");
        assert_eq!(status.mode, "guard");
        assert_eq!(status.battery, 88);
        assert!(status.version.is_empty());
        assert_eq!(status.last_event_at, 0);
        assert!(!status.camera.running);
        assert_eq!(status.camera.zoom, 1.0);
        assert_eq!(status.camera.zoom_min, 1.0);
        assert_eq!(status.camera.zoom_max, 4.0);
        assert!(status.camera.lenses.is_empty());
    }

    #[test]
    fn device_status_parses_full_21_field_response_with_camera() {
        let full = br#"{
            "mode":"camera","battery":100,"charging":true,"thermal":0,"storageFreeMb":51200,
            "version":"0.1.0","watching":2,"maxViewers":5,"grants":3,"live":true,"frameCached":true,
            "lastEventAt":1700000000123,"heartbeatAt":1700000000200,"throttled":false,"paused":false,
            "masked":false,"bitrateKbps":420,"integration":false,"stoppedReason":"none",
            "camera":{"running":true,"lens":"front","lenses":["front"],"canSwitch":false,"zoom":1.5,
                      "zoomMin":1.0,"zoomMax":4.0,"zoomSupported":true,"zoomSteps":[1,1.5,2,2.5,3,3.5,4]},
            "serverTime":1700000000300
        }"#;
        let status = parse_json::<DeviceStatus>(full, "/api/status").expect("full status");
        assert_eq!(status.version, "0.1.0");
        assert_eq!(status.last_event_at, 1700000000123);
        assert!(status.camera.running);
        assert_eq!(status.camera.lens, "front");
        assert_eq!(status.camera.lenses, vec!["front".to_string()]);
        assert!(!status.camera.can_switch);
        assert_eq!(status.camera.zoom, 1.5);
        assert!(status.camera.zoom_supported);
        assert_eq!(status.camera.zoom_steps, vec![1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]);

        // 序列化后字段名与 PRD 的 camelCase 契约一致，且正好 21 个字段。
        let value = serde_json::to_value(&status).expect("serialize status");
        let object = value.as_object().expect("status object");
        assert_eq!(object.len(), 21, "DeviceStatus 必须输出 21 个字段");
        for key in ["version", "lastEventAt", "camera"] {
            assert!(object.contains_key(key), "缺少字段 {key}");
        }
    }

    #[test]
    fn camera_capabilities_parse_pc_node_payload_and_defaults() {
        let pc = br#"{"running":true,"lens":"front","lenses":["front"],"canSwitch":false,
            "zoom":2.0,"zoomMin":1.0,"zoomMax":4.0,"zoomSupported":true,"zoomSteps":[1,1.5,2,2.5,3,3.5,4]}"#;
        let camera = parse_json::<CameraCapabilities>(pc, "/api/camera").expect("pc camera");
        assert!(camera.running);
        assert_eq!(camera.zoom, 2.0);
        let partial = parse_json::<CameraCapabilities>(br#"{"running":true}"#, "/api/camera")
            .expect("partial camera");
        assert!(partial.running);
        assert_eq!(partial.zoom, 1.0);
        assert_eq!(partial.zoom_max, 4.0);
    }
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

    #[test]
    fn clip_part_and_mp4_validation() {
        assert_eq!(normalize_clip_part(" MAIN ").unwrap(), "main");
        assert_eq!(normalize_clip_part("prev").unwrap(), "prev");
        assert!(normalize_clip_part("thumbnail").is_err());

        let mut mp4 = vec![0u8; 2048];
        mp4[4..8].copy_from_slice(b"ftyp");
        assert!(validate_mp4(&mp4).is_ok());

        let mut bad = vec![0u8; 2048];
        bad[4..8].copy_from_slice(b"jpeg");
        assert!(validate_mp4(&bad).is_err());
        assert!(validate_mp4(&[0u8; 8]).is_err());
    }

    /// 手工真机联调（使用 Windows Credential Manager 里已配对令牌）：
    /// $env:QS_DEVICE_HOST="192.168.1.239"; $env:QS_DEVICE_PORT="8443";
    /// $env:QS_EVENT_ID="206"; $env:QS_CLIP_PART="main";
    /// cargo test real_device_live_clip -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_device_live_clip() {
        let host = std::env::var("QS_DEVICE_HOST").expect("QS_DEVICE_HOST");
        let port: u16 = std::env::var("QS_DEVICE_PORT")
            .expect("QS_DEVICE_PORT")
            .parse()
            .expect("port");
        let event_id: i64 = std::env::var("QS_EVENT_ID")
            .expect("QS_EVENT_ID")
            .parse()
            .expect("event id");
        let part = std::env::var("QS_CLIP_PART").unwrap_or_else(|_| "main".to_string());
        let clip = clip_impl(host, port, event_id, part).expect("clip");
        println!(
            "clip: part={} bytes={} type={} path={}",
            clip.part, clip.byte_length, clip.content_type, clip.file_path
        );
        assert!(clip.byte_length > 1024, "clip too small");
        assert_eq!(clip.content_type.to_ascii_lowercase().contains("mp4"), true);
        let removed = cleanup_clips_impl(vec![clip.file_path]).expect("cleanup");
        assert_eq!(removed, 1);
    }

    fn self_signed_leaf() -> (Vec<u8>, Vec<u8>) {
        let key_pair = rcgen::KeyPair::generate().expect("key pair");
        let params = rcgen::CertificateParams::new(vec!["quietsentry-test".to_string()])
            .expect("params");
        let cert = params.self_signed(&key_pair).expect("self signed");
        (cert.der().as_ref().to_vec(), key_pair.public_key_der())
    }

    #[test]
    fn spki_der_from_certificate_matches_public_key_der() {
        let (cert_der, public_key_der) = self_signed_leaf();
        let spki = spki_der_from_certificate(&cert_der).expect("spki");
        assert_eq!(spki, public_key_der);
        let full = spki_fingerprint_colon_hex(&cert_der).expect("fingerprint");
        assert_eq!(full.split(':').count(), 32, "full fingerprint must be 32 bytes");
        assert_eq!(spki_fingerprint_colon_hex(&cert_der).unwrap(), full);
    }

    #[test]
    fn resolve_full_pin_accepts_android_short_fingerprint_prefix() {
        let (cert_der, _) = self_signed_leaf();
        let full = spki_fingerprint_colon_hex(&cert_der).expect("full");
        let bytes: Vec<&str> = full.split(':').collect();
        // 安卓 /api/info.tlsFingerprint 为 SHA-256(SPKI) 前 8 字节大写冒号十六进制
        let short = bytes[..8].join(":");
        let pin = resolve_full_pin(&short, &cert_der).expect("short fingerprint should resolve");
        assert_eq!(pin, crate::cert_pin::normalize_pin_fingerprint(&full).unwrap());
    }

    #[test]
    fn resolve_full_pin_rejects_mismatched_short_fingerprint() {
        let (cert_der, _) = self_signed_leaf();
        let err = resolve_full_pin("00:11:22:33:44:55:66:77", &cert_der).unwrap_err();
        assert!(err.contains("指纹不匹配"), "unexpected error: {err}");
        let err = resolve_full_pin("", &cert_der).unwrap_err();
        assert!(err.contains("长度不足"), "unexpected error: {err}");
    }
}
