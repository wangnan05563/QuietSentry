//! PC 摄像头节点服务（PRD v1.2 §4.2 / §5.7 / §7 PCM-FR-19~22 / NFR-PCM-S7）。
//!
//! - 默认关闭，仅本机用户显式开启；HTTP 8081–8099 / HTTPS 8443–8462，持久化优先复用；
//! - 自签 ECDSA P-256 TLS 证书（持久化）与独立 secp256r1 配对身份密钥；
//! - mDNS `_quietsentry._tcp` 广播（name / fp / https）；
//! - 兼容 Android DeviceServer 接口子集：/api/info、/api/status、/api/pair、/api/live、
//!   /api/snapshot、/api/camera、/api/camera/zoom|switch、/api/pause、/api/events、/api/leave、/api/revoke 等；
//! - 不启用 UPnP/NAT 穿透，不实现 HTTP Basic、/console、ONVIF/RTSP。

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use p256::elliptic_curve::rand_core::OsRng;
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use rand::Rng;
use rand::RngCore;
use rcgen::{CertificateParams, DnType, KeyPair};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::discovery::SERVICE_TYPE;
use crate::monitor::{CAM_MAX_VIEWERS, CAM_ZOOM_MAX, CAM_ZOOM_MIN};
use crate::pc_camera::{PcCameraManager, PcCameraStatus};

pub const HTTP_PORT_START: u16 = 8081;
pub const HTTP_PORT_END: u16 = 8099;
pub const HTTPS_PORT_START: u16 = 8443;
pub const HTTPS_PORT_END: u16 = 8462;
pub const PAIR_CODE_TTL_MS: u64 = 300_000;
pub const PAIR_MAX_FAILS: u32 = 5;
pub const PAIR_COOLDOWN_MS: u64 = 30_000;
pub const MAX_GRANTS: usize = 5;
const NODE_FILE: &str = "pc_camera_node.json";
const ZOOM_STEPS: [f32; 7] = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0];

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let result = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

fn sha256_hex(data: &[u8]) -> String {
    sha256_bytes(data).iter().map(|b| format!("{b:02x}")).collect()
}

fn colon_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
}

fn tls_fingerprint_from_spki(spki: &[u8]) -> String {
    colon_hex(&sha256_bytes(spki))
}

/// 配对身份指纹：身份公钥 SPKI DER 的 SHA-256 前 8 字节，大写冒号十六进制。
pub fn identity_fingerprint(public_key_spki_der: &[u8]) -> String {
    let digest = sha256_bytes(public_key_spki_der);
    colon_hex(&digest[..8])
}

pub fn client_fingerprint_from_spki(public_key_spki_der: &[u8]) -> String {
    let digest = sha256_bytes(public_key_spki_der);
    colon_hex(&digest[..8])
}

fn mdns_name_suffix(identity_fp: &str) -> String {
    identity_fp.chars().filter(|c| c.is_ascii_hexdigit()).take(6).collect::<String>().to_uppercase()
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let a = left.as_bytes();
    let b = right.as_bytes();
    let len = a.len().max(b.len());
    let mut diff = a.len() ^ b.len();
    for i in 0..len {
        diff |= (*a.get(i).unwrap_or(&0) as usize) ^ (*b.get(i).unwrap_or(&0) as usize);
    }
    diff == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantRecord {
    pub token_hash: String,
    pub fingerprint: String,
    pub role: String,
    pub created_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedNode {
    identity_secret_b64: String,
    identity_public_key_b64: String,
    identity_fingerprint: String,
    tls_cert_der_b64: String,
    tls_key_der_b64: String,
    tls_fingerprint: String,
    http_port: Option<u16>,
    https_port: Option<u16>,
    name: String,
    grants: Vec<GrantRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewerInfo {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub role: String,
    pub connected_at: u64,
    pub rtt_ms: u32,
    pub bitrate_kbps: u32,
    pub lens: String,
    pub zoom: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraLog {
    pub id: String,
    pub t: u64,
    pub level: String,
    pub category: String,
    pub code: String,
    pub message: String,
    pub role: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcCameraNodeStatus {
    pub enabled: bool,
    pub node_running: bool,
    pub camera_on: bool,
    pub device_label: String,
    pub lens: String,
    pub lenses: Vec<String>,
    pub zoom: f32,
    pub zoom_min: f32,
    pub zoom_max: f32,
    pub zoom_supported: bool,
    pub paused: bool,
    pub masked: bool,
    pub mirror: bool,
    pub viewers: Vec<ViewerInfo>,
    pub watching: usize,
    pub max_viewers: usize,
    pub pair_code: String,
    pub pair_code_expires_at: u64,
    pub pair_fail_streak: u32,
    pub pair_locked_until: u64,
    pub http_port: u16,
    pub https_port: u16,
    pub identity_fingerprint: String,
    pub tls_fingerprint: String,
    pub mdns_name: String,
    pub qr_payload: String,
    pub unavailable_reason: Option<String>,
    pub local_ip: String,
    pub mdns_registered: bool,
    pub port_changed: bool,
    pub upnp_enabled: bool,
    pub nat_traversal: String,
    pub grants: usize,
    pub started_at: Option<u64>,
    pub last_error: Option<String>,
}

struct NodeRuntime {
    stop: Arc<AtomicBool>,
    threads: Vec<thread::JoinHandle<()>>,
    daemon: Option<ServiceDaemon>,
    mdns_fullname: Option<String>,
}

struct NodeInner {
    data_dir: PathBuf,
    running: bool,
    persisted: PersistedNode,
    name: String,
    http_port: u16,
    https_port: u16,
    port_changed: bool,
    local_ip: String,
    pair_code: Option<String>,
    pair_code_expires_at: u64,
    pair_fail_streak: u32,
    pair_locked_until: u64,
    viewers: HashMap<String, ViewerInfo>,
    logs: VecDeque<CameraLog>,
    heartbeat_at: u64,
    mdns_registered: bool,
    started_at: Option<u64>,
    last_error: Option<String>,
    tls_config: Option<Arc<ServerConfig>>,
    runtime: Option<NodeRuntime>,
}

#[derive(Clone)]
pub struct PcCameraNodeManager {
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
    data_dir: PathBuf,
}

fn node_path(data_dir: &Path) -> PathBuf {
    data_dir.join(NODE_FILE)
}

fn generate_identity_and_tls(name: &str) -> Result<(String, String, String, String, String, String), String> {
    let secret = SecretKey::random(&mut OsRng);
    let secret_b64 = STANDARD.encode(secret.to_bytes());
    let public_key = secret.public_key();
    let public_der = public_key
        .to_public_key_der()
        .map_err(|error| format!("导出配对身份公钥失败：{error}"))?;
    let public_b64 = STANDARD.encode(public_der.as_bytes());
    let id_fp = identity_fingerprint(public_der.as_bytes());

    let mut params = CertificateParams::new(vec![
        "localhost".to_string(),
        "quietsentry-pc.local".to_string(),
        "127.0.0.1".to_string(),
        local_ipv4().to_string(),
    ])
    .map_err(|error| format!("生成 TLS 证书参数失败：{error}"))?;
    params.distinguished_name.push(DnType::CommonName, name.to_string());
    let key_pair = KeyPair::generate().map_err(|error| format!("生成 TLS 私钥失败：{error}"))?;
    let cert = params
        .self_signed(&key_pair)
        .map_err(|error| format!("生成自签 TLS 证书失败：{error}"))?;
    let cert_der = cert.der().to_vec();
    let key_der = key_pair.serialize_der();
    let tls_fp = tls_fingerprint_from_spki(&key_pair.public_key_der());
    Ok((
        secret_b64,
        public_b64,
        id_fp,
        STANDARD.encode(cert_der),
        STANDARD.encode(key_der),
        tls_fp,
    ))
}

fn load_or_create_persisted(data_dir: &Path) -> Result<PersistedNode, String> {
    let _ = fs::create_dir_all(data_dir);
    let path = node_path(data_dir);
    let existing = fs::read_to_string(&path).ok().and_then(|raw| serde_json::from_str::<PersistedNode>(&raw).ok());
    if let Some(node) = existing {
        if !node.identity_secret_b64.is_empty()
            && !node.identity_fingerprint.is_empty()
            && !node.tls_cert_der_b64.is_empty()
            && !node.tls_key_der_b64.is_empty()
            && !node.tls_fingerprint.is_empty()
        {
            return Ok(node);
        }
    }
    let host = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into());
    let name = format!("{host} · PC 摄像头");
    let (secret_b64, public_b64, id_fp, cert_b64, key_b64, tls_fp) = generate_identity_and_tls(&name)?;
    let node = PersistedNode {
        identity_secret_b64: secret_b64,
        identity_public_key_b64: public_b64,
        identity_fingerprint: id_fp,
        tls_cert_der_b64: cert_b64,
        tls_key_der_b64: key_b64,
        tls_fingerprint: tls_fp,
        http_port: None,
        https_port: None,
        name,
        grants: Vec::new(),
    };
    save_persisted(data_dir, &node)?;
    Ok(node)
}

fn save_persisted(data_dir: &Path, node: &PersistedNode) -> Result<(), String> {
    let _ = fs::create_dir_all(data_dir);
    let path = node_path(data_dir);
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(node).map_err(|error| format!("序列化节点配置失败：{error}"))?;
    fs::write(&tmp, data).map_err(|error| format!("写入节点配置失败：{error}"))?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|error| format!("保存节点配置失败：{error}"))?;
    Ok(())
}

fn load_tls_config(cert_der_b64: &str, key_der_b64: &str) -> Result<Arc<ServerConfig>, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cert_der = STANDARD.decode(cert_der_b64).map_err(|error| format!("TLS 证书损坏：{error}"))?;
    let key_der = STANDARD.decode(key_der_b64).map_err(|error| format!("TLS 私钥损坏：{error}"))?;
    let cert = CertificateDer::from(cert_der);
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_der));
    let config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .map_err(|error| format!("构建 TLS 服务配置失败：{error}"))?;
    Ok(Arc::new(config))
}

fn detect_local_ipv4() -> Ipv4Addr {
    let socket = match UdpSocket::bind("0.0.0.0:0") {
        Ok(socket) => socket,
        Err(_) => return Ipv4Addr::new(127, 0, 0, 1),
    };
    if socket.connect("8.8.8.8:80").is_ok() {
        if let Ok(addr) = socket.local_addr() {
            if let IpAddr::V4(ip) = addr.ip() {
                if !ip.is_loopback() && !ip.is_link_local() {
                    return ip;
                }
            }
        }
    }
    Ipv4Addr::new(127, 0, 0, 1)
}

fn local_ipv4() -> Ipv4Addr {
    detect_local_ipv4()
}

fn bind_port_in_range(preferred: Option<u16>, start: u16, end: u16) -> Result<(TcpListener, u16), String> {
    let mut candidates = Vec::new();
    if let Some(p) = preferred {
        if (start..=end).contains(&p) {
            candidates.push(p);
        }
    }
    for p in start..=end {
        if !candidates.contains(&p) {
            candidates.push(p);
        }
    }
    for port in candidates {
        let addr = format!("0.0.0.0:{port}");
        if let Ok(listener) = TcpListener::bind(&addr) {
            let _ = listener.set_nonblocking(true);
            return Ok((listener, port));
        }
    }
    Err(format!("E_CAM_PORT_BUSY：端口段 {start}–{end} 全部被占用"))
}

fn generate_pair_code() -> String {
    let value: u32 = rand::thread_rng().gen_range(0..1_000_000);
    format!("{value:06}")
}

fn issue_pair_code(inner: &mut NodeInner) {
    let code = generate_pair_code();
    inner.pair_code = Some(code);
    inner.pair_code_expires_at = now_ms() + PAIR_CODE_TTL_MS;
    inner.pair_fail_streak = 0;
    inner.pair_locked_until = 0;
}

fn push_log(inner: &mut NodeInner, level: &str, code: &str, message: impl Into<String>, role: Option<String>, source: Option<String>) {
    let id = format!("camlog-{}", uuid::Uuid::new_v4());
    inner.logs.push_back(CameraLog {
        id,
        t: now_ms(),
        level: level.into(),
        category: "CAMERA".into(),
        code: code.into(),
        message: message.into(),
        role,
        source,
    });
    while inner.logs.len() > 200 {
        inner.logs.pop_front();
    }
}

fn refresh_heartbeat(inner: &mut NodeInner, camera: &PcCameraManager) {
    let status = camera.status();
    let live = status.running && !status.paused;
    let now = now_ms();
    if live && (inner.heartbeat_at == 0 || now.saturating_sub(inner.heartbeat_at) >= 30_000) {
        inner.heartbeat_at = now;
    }
}

impl PcCameraNodeManager {
    pub fn new(camera: PcCameraManager, data_dir: PathBuf) -> Self {
        let (persisted, last_error) = match load_or_create_persisted(&data_dir) {
            Ok(node) => (node, None),
            Err(error) => {
                let fallback = PersistedNode {
                    name: "PC 摄像头".into(),
                    ..Default::default()
                };
                (fallback, Some(error))
            }
        };
        let name = if persisted.name.trim().is_empty() {
            "PC 摄像头".into()
        } else {
            persisted.name.clone()
        };
        let local_ip = local_ipv4().to_string();
        let inner = NodeInner {
            data_dir: data_dir.clone(),
            running: false,
            http_port: persisted.http_port.unwrap_or(0),
            https_port: persisted.https_port.unwrap_or(0),
            port_changed: false,
            local_ip,
            name,
            pair_code: None,
            pair_code_expires_at: 0,
            pair_fail_streak: 0,
            pair_locked_until: 0,
            viewers: HashMap::new(),
            logs: VecDeque::new(),
            heartbeat_at: 0,
            mdns_registered: false,
            started_at: None,
            last_error,
            tls_config: None,
            runtime: None,
            persisted,
        };
        Self {
            inner: Arc::new(Mutex::new(inner)),
            camera,
            data_dir,
        }
    }

    pub fn start(&self) -> Result<PcCameraNodeStatus, String> {
        let mut inner = self.inner.lock().map_err(|_| "节点状态锁失败")?;
        if inner.running {
            return Ok(self.status_locked(&inner));
        }
        let preferred_http = inner.persisted.http_port;
        let preferred_https = inner.persisted.https_port;
        let (http_listener, http_port) =
            bind_port_in_range(preferred_http, HTTP_PORT_START, HTTP_PORT_END)?;
        let (https_listener, https_port) =
            match bind_port_in_range(preferred_https, HTTPS_PORT_START, HTTPS_PORT_END) {
                Ok(pair) => pair,
                Err(error) => {
                    drop(http_listener);
                    return Err(error);
                }
            };
        let port_changed = preferred_http != Some(http_port) || preferred_https != Some(https_port);
        let tls_config = load_tls_config(
            &inner.persisted.tls_cert_der_b64,
            &inner.persisted.tls_key_der_b64,
        )?;

        let local_ip = detect_local_ipv4().to_string();
        inner.local_ip = local_ip.clone();
        inner.http_port = http_port;
        inner.https_port = https_port;
        inner.port_changed = port_changed;
        issue_pair_code(&mut inner);
        inner.heartbeat_at = {
            let st = self.camera.status();
            if st.running && !st.paused { now_ms() } else { 0 }
        };
        inner.tls_config = Some(tls_config.clone());
        inner.viewers.clear();
        inner.last_error = None;

        let stop = Arc::new(AtomicBool::new(false));
        let mut threads = Vec::new();
        let inner_arc = self.inner.clone();
        let camera_http = self.camera.clone();
        let stop_http = stop.clone();
        threads.push(
            thread::Builder::new()
                .name("qs-camera-http".into())
                .spawn(move || http_accept_loop(http_listener, stop_http, inner_arc, camera_http))
                .map_err(|error| format!("启动 HTTP 监听线程失败：{error}"))?,
        );
        let inner_arc2 = self.inner.clone();
        let camera_https = self.camera.clone();
        let stop_https = stop.clone();
        threads.push(
            thread::Builder::new()
                .name("qs-camera-https".into())
                .spawn(move || {
                    https_accept_loop(https_listener, stop_https, inner_arc2, camera_https, tls_config)
                })
                .map_err(|error| format!("启动 HTTPS 监听线程失败：{error}"))?,
        );

        let (daemon, mdns_fullname, mdns_registered) = match register_mdns(
            &inner.persisted.identity_fingerprint,
            &inner.name,
            http_port,
            https_port,
            &local_ip,
        ) {
            Ok((daemon, fullname)) => (Some(daemon), Some(fullname), true),
            Err(error) => {
                inner.last_error = Some(error);
                (None, None, false)
            }
        };
        inner.mdns_registered = mdns_registered;
        inner.runtime = Some(NodeRuntime {
            stop,
            threads,
            daemon,
            mdns_fullname,
        });
        inner.running = true;
        inner.started_at = Some(now_ms());

        inner.persisted.http_port = Some(http_port);
        inner.persisted.https_port = Some(https_port);
        inner.persisted.name = inner.name.clone();
        if let Err(error) = save_persisted(&self.data_dir, &inner.persisted) {
            inner.last_error = Some(error);
        }
        push_log(
            &mut inner,
            "INFO",
            "E_CAM_NODE_STARTED",
            format!("本机摄像头节点已启动：HTTP {http_port} / HTTPS {https_port}，mDNS {}", if mdns_registered { "已注册" } else { "未注册" }),
            None,
            Some("local".into()),
        );
        Ok(self.status_locked(&inner))
    }

    pub fn stop(&self) -> PcCameraNodeStatus {
        let runtime = {
            let mut inner = match self.inner.lock() {
                Ok(inner) => inner,
                Err(_) => return self.fallback_status(),
            };
            if !inner.running {
                return self.status_locked(&inner);
            }
            inner.running = false;
            inner.mdns_registered = false;
            inner.pair_code = None;
            inner.pair_code_expires_at = 0;
            inner.pair_fail_streak = 0;
            inner.pair_locked_until = 0;
            inner.viewers.clear();
            inner.tls_config = None;
            inner.runtime.take()
        };
        if let Some(runtime) = runtime {
            runtime.stop.store(true, Ordering::SeqCst);
            if let (Some(daemon), Some(fullname)) = (&runtime.daemon, &runtime.mdns_fullname) {
                let _ = daemon.unregister(fullname);
                let _ = daemon.shutdown();
            }
            for handle in runtime.threads {
                let _ = handle.join();
            }
        }
        if let Ok(mut inner) = self.inner.lock() {
            inner.started_at = None;
            push_log(
                &mut inner,
                "INFO",
                "E_CAM_NODE_STOPPED",
                "本机摄像头节点已停止，端口与 mDNS 广播已关闭",
                None,
                Some("local".into()),
            );
            self.status_locked(&inner)
        } else {
            self.fallback_status()
        }
    }

    pub fn refresh_pair_code(&self) -> Result<PcCameraNodeStatus, String> {
        let mut inner = self.inner.lock().map_err(|_| "节点状态锁失败")?;
        if !inner.running {
            return Err("节点未启动".into());
        }
        issue_pair_code(&mut inner);
        push_log(&mut inner, "INFO", "E_CAM_PAIR_CODE", "本机已刷新配对码", None, Some("local".into()));
        Ok(self.status_locked(&inner))
    }

    pub fn clear_grants_local(&self) -> Result<PcCameraNodeStatus, String> {
        let mut inner = self.inner.lock().map_err(|_| "节点状态锁失败")?;
        inner.persisted.grants.clear();
        save_persisted(&self.data_dir, &inner.persisted)?;
        push_log(&mut inner, "INFO", "E_CAM_PAIR_REVOKED", "本机已撤销全部授权", None, Some("local".into()));
        Ok(self.status_locked(&inner))
    }

    pub fn logs(&self, limit: Option<usize>) -> Vec<CameraLog> {
        let Ok(inner) = self.inner.lock() else { return Vec::new() };
        let max = limit.unwrap_or(100).min(inner.logs.len());
        let skip = inner.logs.len().saturating_sub(max);
        inner.logs.iter().skip(skip).cloned().collect()
    }

    pub fn status(&self) -> PcCameraNodeStatus {
        match self.inner.lock() {
            Ok(inner) => self.status_locked(&inner),
            Err(_) => self.fallback_status(),
        }
    }

    fn fallback_status(&self) -> PcCameraNodeStatus {
        let st = self.camera.status();
        PcCameraNodeStatus {
            enabled: false,
            node_running: false,
            camera_on: st.running,
            device_label: "PC 摄像头".into(),
            lens: "front".into(),
            lenses: vec!["front".into()],
            zoom: st.zoom,
            zoom_min: CAM_ZOOM_MIN,
            zoom_max: CAM_ZOOM_MAX,
            zoom_supported: true,
            paused: st.paused,
            masked: st.masked,
            mirror: st.mirror,
            viewers: Vec::new(),
            watching: 0,
            max_viewers: CAM_MAX_VIEWERS,
            pair_code: String::new(),
            pair_code_expires_at: 0,
            pair_fail_streak: 0,
            pair_locked_until: 0,
            http_port: 0,
            https_port: 0,
            identity_fingerprint: String::new(),
            tls_fingerprint: String::new(),
            mdns_name: String::new(),
            qr_payload: String::new(),
            unavailable_reason: st.last_error.map(|error| error.code),
            local_ip: String::new(),
            mdns_registered: false,
            port_changed: false,
            upnp_enabled: false,
            nat_traversal: "disabled".into(),
            grants: 0,
            started_at: None,
            last_error: None,
        }
    }

    fn status_locked(&self, inner: &NodeInner) -> PcCameraNodeStatus {
        let st = self.camera.status();
        let pair_code = inner.pair_code.clone().unwrap_or_default();
        let mdns_name = format!("QuietSentry-{}", mdns_name_suffix(&inner.persisted.identity_fingerprint));
        let qr_payload = format!(
            "quietsentry://pair?host={}&port={}&code={}&fp={}",
            inner.local_ip, inner.http_port, pair_code, inner.persisted.identity_fingerprint
        );
        let mut viewers: Vec<ViewerInfo> = inner.viewers.values().cloned().collect();
        viewers.sort_by_key(|v| v.connected_at);
        PcCameraNodeStatus {
            enabled: inner.running,
            node_running: inner.running,
            camera_on: st.running,
            device_label: inner.name.clone(),
            lens: "front".into(),
            lenses: vec!["front".into()],
            zoom: st.zoom,
            zoom_min: CAM_ZOOM_MIN,
            zoom_max: CAM_ZOOM_MAX,
            zoom_supported: true,
            paused: st.paused,
            masked: st.masked,
            mirror: st.mirror,
            viewers,
            watching: inner.viewers.len(),
            max_viewers: CAM_MAX_VIEWERS,
            pair_code,
            pair_code_expires_at: inner.pair_code_expires_at,
            pair_fail_streak: inner.pair_fail_streak,
            pair_locked_until: inner.pair_locked_until,
            http_port: inner.http_port,
            https_port: inner.https_port,
            identity_fingerprint: inner.persisted.identity_fingerprint.clone(),
            tls_fingerprint: inner.persisted.tls_fingerprint.clone(),
            mdns_name,
            qr_payload,
            unavailable_reason: st.last_error.as_ref().map(|error| error.code.clone()),
            local_ip: inner.local_ip.clone(),
            mdns_registered: inner.mdns_registered,
            port_changed: inner.port_changed,
            upnp_enabled: false,
            nat_traversal: "disabled".into(),
            grants: inner.persisted.grants.len(),
            started_at: inner.started_at,
            last_error: inner.last_error.clone(),
        }
    }
}

fn register_mdns(
    identity_fp: &str,
    name: &str,
    http_port: u16,
    https_port: u16,
    local_ip: &str,
) -> Result<(ServiceDaemon, String), String> {
    let daemon = ServiceDaemon::new().map_err(|error| format!("mDNS 服务启动失败：{error}"))?;
    let instance = format!("QuietSentry-{}", mdns_name_suffix(identity_fp));
    let hostname = format!("{instance}.local.");
    let https = https_port.to_string();
    let properties: &[(&str, &str)] = &[("name", name), ("fp", identity_fp), ("https", &https)];
    let ip: IpAddr = local_ip.parse().unwrap_or(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)));
    let info = ServiceInfo::new(SERVICE_TYPE, &instance, &hostname, ip, http_port, properties)
        .map_err(|error| format!("mDNS 服务信息无效：{error}"))?;
    let fullname = info.get_fullname().to_string();
    daemon.register(info).map_err(|error| format!("mDNS 注册失败：{error}"))?;
    Ok((daemon, fullname))
}

// ───────────────────────── 监听线程 ─────────────────────────

fn http_accept_loop(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
) {
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                let inner = inner.clone();
                let camera = camera.clone();
                let stop = stop.clone();
                let _ = thread::Builder::new()
                    .name("qs-camera-http-conn".into())
                    .spawn(move || {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        handle_http_conn(stream, stop, inner, camera);
                    });
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => break,
        }
    }
    drop(listener);
}

fn https_accept_loop(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
    tls_config: Arc<ServerConfig>,
) {
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                let inner = inner.clone();
                let camera = camera.clone();
                let stop = stop.clone();
                let config = tls_config.clone();
                let _ = thread::Builder::new()
                    .name("qs-camera-https-conn".into())
                    .spawn(move || {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        let conn = match ServerConnection::new(config) {
                            Ok(conn) => conn,
                            Err(_) => return,
                        };
                        let mut tls = StreamOwned::new(conn, stream);
                        handle_https_conn(&mut tls, stop, inner, camera);
                        let _ = tls.conn.send_close_notify();
                        let _ = tls.flush();
                    });
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => break,
        }
    }
    drop(listener);
}

// ───────────────────────── HTTP 解析与响应 ─────────────────────────

#[derive(Debug, Clone)]
struct HttpRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl HttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_ascii_lowercase()).map(String::as_str)
    }
    fn query_get(&self, name: &str) -> Option<&str> {
        self.query.get(name).map(String::as_str)
    }
    fn token(&self) -> Option<String> {
        if let Some(token) = self.header("x-auth-token") {
            if !token.trim().is_empty() {
                return Some(token.trim().to_string());
            }
        }
        self.query_get("token").map(str::trim).filter(|t| !t.is_empty()).map(ToString::to_string)
    }
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(code) = u8::from_str_radix(hex, 16) {
                    out.push(code);
                    i += 3;
                    continue;
                }
                out.push(b'%');
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for item in query.split('&') {
        if item.is_empty() {
            continue;
        }
        let (key, value) = item.split_once('=').unwrap_or((item, ""));
        map.insert(percent_decode(key), percent_decode(value));
    }
    map
}

fn read_http_request<S: Read>(stream: &mut S) -> Result<HttpRequest, String> {
    let mut buffer = Vec::with_capacity(2048);
    let mut temp = [0u8; 2048];
    let header_end;
    loop {
        let read = stream.read(&mut temp).map_err(|error| format!("读取请求失败：{error}"))?;
        if read == 0 {
            return Err("连接提前关闭".into());
        }
        buffer.extend_from_slice(&temp[..read]);
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buffer.len() > 32 * 1024 {
            return Err("请求头过大".into());
        }
    }
    let header_text = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_uppercase();
    let target = parts.next().unwrap_or_default().to_string();
    let (path_raw, query_raw) = target.split_once('?').unwrap_or((&target, ""));
    let path = percent_decode(path_raw);
    let query = parse_query(query_raw);
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            headers.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > 64 * 1024 {
        return Err("请求体过大".into());
    }
    let mut body = buffer[header_end..].to_vec();
    while body.len() < content_length {
        let need = content_length - body.len();
        let take = need.min(temp.len());
        let read = stream.read(&mut temp[..take]).map_err(|error| format!("读取请求体失败：{error}"))?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&temp[..read]);
    }
    body.truncate(content_length);
    Ok(HttpRequest { method, path, query, headers, body })
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        429 => "Too Many Requests",
        501 => "Not Implemented",
        _ => "Error",
    }
}

fn write_json_with_headers<S: Write>(
    stream: &mut S,
    status: u16,
    body: &Value,
    extra: &[(&str, &str)],
) -> std::io::Result<()> {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let mut head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        reason_phrase(status),
        payload.len()
    );
    for (key, value) in extra {
        head.push_str(&format!("{key}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(&payload)?;
    stream.flush()
}

fn write_json<S: Write>(stream: &mut S, status: u16, body: &Value) -> std::io::Result<()> {
    write_json_with_headers(stream, status, body, &[])
}

fn write_error<S: Write>(stream: &mut S, status: u16, code: &str) -> std::io::Result<()> {
    write_json(stream, status, &json!({"error": code}))
}

// ───────────────────────── 服务端核心 ─────────────────────────

fn storage_free_mb() -> i64 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let path: Vec<u16> = "C:\\".encode_utf16().chain(std::iter::once(0)).collect();
        let mut free_to_caller: u64 = 0;
        let mut total: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free_to_caller, &mut total, &mut total_free) };
        if ok != 0 {
            return (free_to_caller / (1024 * 1024)) as i64;
        }
    }
    0
}

fn camera_object(status: &PcCameraStatus) -> Value {
    json!({
        "running": status.running && !status.paused,
        "lens": "front",
        "lenses": ["front"],
        "canSwitch": false,
        "zoom": status.zoom,
        "zoomMin": CAM_ZOOM_MIN,
        "zoomMax": CAM_ZOOM_MAX,
        "zoomSupported": true,
        "zoomSteps": ZOOM_STEPS,
    })
}

fn build_info(inner: &NodeInner, camera: &PcCameraManager) -> Value {
    let st = camera.status();
    let live = st.running && !st.paused;
    let frame_cached = live && camera.latest_frame_for_quality("main").is_some();
    let has_owner = inner.persisted.grants.iter().any(|g| g.role == "owner");
    json!({
        "id": inner.persisted.identity_fingerprint,
        "name": inner.name,
        "model": "PC Camera",
        "appVersion": env!("CARGO_PKG_VERSION"),
        "port": inner.http_port,
        "tlsPort": inner.https_port,
        "tlsFingerprint": inner.persisted.tls_fingerprint,
        "mode": if live { "camera" } else { "idle" },
        "live": live,
        "frameCached": frame_cached,
        "hasOwner": has_owner,
        "lastEventAt": 0,
        "serverTime": now_ms(),
    })
}

fn build_status(inner: &NodeInner, camera: &PcCameraManager) -> Value {
    let st = camera.status();
    let live = st.running && !st.paused;
    let frame_cached = live && camera.latest_frame_for_quality("main").is_some();
    json!({
        "mode": if live { "camera" } else { "idle" },
        "battery": 100,
        "charging": true,
        "thermal": 0,
        "storageFreeMb": storage_free_mb(),
        "version": env!("CARGO_PKG_VERSION"),
        "watching": inner.viewers.len(),
        "maxViewers": CAM_MAX_VIEWERS,
        "grants": inner.persisted.grants.len(),
        "live": live,
        "frameCached": frame_cached,
        "lastEventAt": 0,
        "heartbeatAt": inner.heartbeat_at,
        "throttled": false,
        "paused": st.paused,
        "masked": st.masked,
        "bitrateKbps": if live { st.bitrate_kbps } else { 0 },
        "integration": false,
        "stoppedReason": "none",
        "camera": camera_object(&st),
        "serverTime": now_ms(),
    })
}

fn authenticate(inner: &NodeInner, token: &str) -> Option<GrantRecord> {
    let hash = sha256_hex(token.as_bytes());
    let now = now_ms();
    inner
        .persisted
        .grants
        .iter()
        .find(|grant| {
            constant_time_eq(&grant.token_hash, &hash)
                && (grant.expires_at == 0 || grant.expires_at > now)
        })
        .cloned()
}

fn parse_body_json(req: &HttpRequest) -> Result<Value, ()> {
    serde_json::from_slice::<Value>(&req.body).map_err(|_| ())
}

fn handle_http_conn(
    mut stream: TcpStream,
    _stop: Arc<AtomicBool>,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
) {
    let req = match read_http_request(&mut stream) {
        Ok(req) => req,
        Err(_) => return,
    };
    if req.method == "GET" && req.path == "/api/info" {
        let body = match inner.lock() {
            Ok(inner) => build_info(&inner, &camera),
            Err(_) => return,
        };
        let _ = write_json(&mut stream, 200, &body);
    } else {
        let _ = write_error(&mut stream, 403, "https_required");
    }
}

fn handle_https_conn<S: Read + Write>(
    stream: &mut S,
    stop: Arc<AtomicBool>,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
) {
    let req = match read_http_request(stream) {
        Ok(req) => req,
        Err(_) => return,
    };

    if req.method == "GET" && req.path == "/api/info" {
        let body = match inner.lock() {
            Ok(mut inner) => {
                let _ = &stop;
                refresh_heartbeat(&mut inner, &camera);
                build_info(&inner, &camera)
            }
            Err(_) => return,
        };
        let _ = write_json(stream, 200, &body);
        return;
    }

    if req.path == "/api/pair" {
        if req.method != "POST" {
            let _ = write_error(stream, 400, "bad_json");
            return;
        }
        let response = handle_pair_request(&req, &inner, &camera);
        match response {
            PairResponse { status, body, retry_after } => {
                if let Some(sec) = retry_after {
                    let _ = write_json_with_headers(
                        stream,
                        status,
                        &body,
                        &[("Retry-After", &sec.to_string())],
                    );
                } else {
                    let _ = write_json(stream, status, &body);
                }
            }
        }
        return;
    }

    let token = match req.token() {
        Some(token) => token,
        None => {
            let _ = write_error(stream, 401, "unauthorized");
            return;
        }
    };
    let grant = {
        let inner_guard = match inner.lock() {
            Ok(inner) => inner,
            Err(_) => return,
        };
        match authenticate(&inner_guard, &token) {
            Some(grant) => grant,
            None => {
                drop(inner_guard);
                let _ = write_error(stream, 401, "unauthorized");
                return;
            }
        }
    };

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/status") => {
            let body = match inner.lock() {
                Ok(mut inner_guard) => {
                    refresh_heartbeat(&mut inner_guard, &camera);
                    build_status(&inner_guard, &camera)
                }
                Err(_) => return,
            };
            let _ = write_json(stream, 200, &body);
        }
        ("GET", "/api/camera") => {
            let body = camera_object(&camera.status());
            let _ = write_json(stream, 200, &body);
        }
        ("GET", "/api/live") => {
            handle_live(stream, &req, stop, inner, camera, grant);
        }
        ("GET", "/api/snapshot") => {
            handle_snapshot(stream, inner, camera);
        }
        ("GET", "/api/events") => {
            let _ = write_json(stream, 200, &json!({"events": [], "nextCursor": null}));
        }
        ("GET", "/api/integration") => {
            let _ = write_json(stream, 200, &json!({"enabled": false}));
        }
        ("GET", "/api/thumbnail") | ("GET", "/api/clip") => {
            let _ = write_error(stream, 404, "not_found");
        }
        ("POST", "/api/camera/zoom") => {
            handle_camera_zoom(stream, &req, inner, camera, grant);
        }
        ("POST", "/api/camera/switch") => {
            handle_camera_switch(stream, &req, camera, grant);
        }
        ("POST", "/api/pause") => {
            handle_pause(stream, inner, camera, grant);
        }
        ("POST", "/api/leave") => {
            handle_leave(stream, &req, inner, grant);
        }
        ("POST", "/api/revoke") => {
            handle_revoke(stream, &req, &inner, &camera, grant);
        }
        ("POST", "/api/siren")
        | ("POST", "/api/siren/stop")
        | ("POST", "/api/torch")
        | ("POST", "/api/torch/stop")
        | ("POST", "/api/talk")
        | ("POST", "/api/integration/disable") => {
            let _ = write_error(stream, 501, "unsupported_on_pc");
        }
        _ => {
            let _ = write_error(stream, 404, "not_found");
        }
    }
}

struct PairResponse {
    status: u16,
    body: Value,
    retry_after: Option<u64>,
}

fn pair_error(status: u16, code: &str, retry_after: Option<u64>) -> PairResponse {
    let mut body = json!({"error": code});
    if let Some(sec) = retry_after {
        body["retryAfterSec"] = json!(sec);
    }
    PairResponse { status, body, retry_after }
}

fn handle_pair_request(
    req: &HttpRequest,
    inner: &Arc<Mutex<NodeInner>>,
    _camera: &PcCameraManager,
) -> PairResponse {
    let payload = match parse_body_json(req) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => return pair_error(400, "bad_json", None),
    };
    let mut inner_guard = match inner.lock() {
        Ok(inner) => inner,
        Err(_) => return pair_error(400, "bad_json", None),
    };
    let now = now_ms();
    if inner_guard.pair_locked_until > now {
        let remaining = inner_guard.pair_locked_until - now;
        let sec = (remaining + 999) / 1000;
        return pair_error(403, "pair_locked", Some(sec.max(1)));
    }
    if let Some(value) = payload.get("recoveryCode") {
        let present = match value {
            Value::String(s) => !s.is_empty(),
            Value::Null => false,
            _ => true,
        };
        if present {
            push_log(
                &mut inner_guard,
                "WARN",
                "E_CAM_PAIR_REJECTED",
                "配对被拒：P0 不支持恢复码，既有授权保持不变",
                None,
                Some("remote".into()),
            );
            return pair_error(403, "invalid_recovery", None);
        }
    }
    if let Some(value) = payload.get("invite") {
        let present = match value {
            Value::String(s) => !s.is_empty(),
            Value::Null => false,
            _ => true,
        };
        if present {
            push_log(
                &mut inner_guard,
                "WARN",
                "E_CAM_PAIR_REJECTED",
                "配对被拒：P0 不支持邀请令牌",
                None,
                Some("remote".into()),
            );
            return pair_error(403, "invalid_invite", None);
        }
    }
    let public_key_b64 = payload
        .get("publicKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string);
    let Some(public_key_b64) = public_key_b64 else {
        return pair_error(400, "missing_public_key", None);
    };
    let code = payload
        .get("code")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string);
    let Some(code) = code else {
        return pair_error(403, "missing_code", None);
    };
    let key_der = match STANDARD.decode(public_key_b64.as_bytes()) {
        Ok(bytes) => bytes,
        Err(_) => return pair_error(400, "bad_public_key", None),
    };
    if PublicKey::from_public_key_der(&key_der).is_err() {
        return pair_error(400, "bad_public_key", None);
    }
    let client_fp = client_fingerprint_from_spki(&key_der);

    let code_valid = inner_guard.pair_code.is_some()
        && now <= inner_guard.pair_code_expires_at
        && constant_time_eq(inner_guard.pair_code.as_deref().unwrap_or(""), &code);
    if !code_valid {
        inner_guard.pair_fail_streak = inner_guard.pair_fail_streak.saturating_add(1);
        if inner_guard.pair_fail_streak >= PAIR_MAX_FAILS {
            inner_guard.pair_fail_streak = 0;
            inner_guard.pair_locked_until = now + PAIR_COOLDOWN_MS;
            push_log(
                &mut inner_guard,
                "WARN",
                "E_CAM_PAIR_LOCKED",
                format!("配对码连续失败 {} 次，已进入 30 秒冷却", PAIR_MAX_FAILS),
                None,
                Some("remote".into()),
            );
            return pair_error(403, "pair_locked", Some(30));
        }
        push_log(
            &mut inner_guard,
            "WARN",
            "E_CAM_PAIR_REJECTED",
            "配对被拒：invalid_code（配对码错误或已过期）",
            None,
            Some("remote".into()),
        );
        return pair_error(403, "invalid_code", None);
    }

    let existing = inner_guard
        .persisted
        .grants
        .iter()
        .find(|grant| grant.fingerprint == client_fp)
        .cloned();
    if existing.is_none() && inner_guard.persisted.grants.len() >= MAX_GRANTS {
        push_log(
            &mut inner_guard,
            "WARN",
            "E_CAM_PAIR_REJECTED",
            "配对被拒：limit_reached（授权名额 5/5 已满）",
            None,
            Some("remote".into()),
        );
        return pair_error(403, "limit_reached", None);
    }

    let mut token_bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut token_bytes);
    let token = URL_SAFE_NO_PAD.encode(token_bytes);
    let token_hash = sha256_hex(token.as_bytes());
    let role = existing
        .as_ref()
        .map(|grant| grant.role.clone())
        .unwrap_or_else(|| {
            if inner_guard.persisted.grants.iter().any(|g| g.role == "owner") {
                "member".into()
            } else {
                "owner".into()
            }
        });
    // 配对码一次性使用：成功即失效。
    inner_guard.pair_code = None;
    inner_guard.pair_code_expires_at = 0;
    inner_guard.pair_fail_streak = 0;
    inner_guard.pair_locked_until = 0;
    let record = GrantRecord {
        token_hash,
        fingerprint: client_fp.clone(),
        role: role.clone(),
        created_at: now,
        expires_at: 0,
    };
    if let Some(existing) = existing {
        if let Some(slot) = inner_guard
            .persisted
            .grants
            .iter_mut()
            .find(|grant| grant.fingerprint == existing.fingerprint)
        {
            *slot = record;
        }
    } else {
        inner_guard.persisted.grants.push(record);
    }
    let grant_count = inner_guard.persisted.grants.len();
    push_log(
        &mut inner_guard,
        "INFO",
        "E_PAIRED",
        format!("观看端已配对（{role}），当前授权 {grant_count}/5"),
        Some(role.clone()),
        Some("remote".into()),
    );
    let persisted = inner_guard.persisted.clone();
    let data_dir = inner_guard.data_dir.clone();
    let _ = save_persisted(&data_dir, &persisted);
    PairResponse {
        status: 200,
        body: json!({
            "token": token,
            "role": role,
            "fingerprint": client_fp,
            "serverPublicKey": persisted.identity_public_key_b64,
            "expiresAt": 0,
        }),
        retry_after: None,
    }
}


fn handle_camera_zoom<S: Write>(
    stream: &mut S,
    req: &HttpRequest,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
    grant: GrantRecord,
) {
    let st = camera.status();
    if !st.running || st.paused {
        let _ = write_error(stream, 409, "not_running");
        return;
    }
    let payload = match parse_body_json(req) {
        Ok(value) => value,
        Err(_) => {
            let _ = write_error(stream, 400, "bad_json");
            return;
        }
    };
    let ratio = match payload.get("ratio") {
        Some(Value::Number(number)) => number.as_f64(),
        Some(_) => {
            let _ = write_error(stream, 400, "bad_zoom");
            return;
        }
        None => {
            let _ = write_error(stream, 400, "bad_json");
            return;
        }
    };
    let Some(ratio) = ratio else {
        let _ = write_error(stream, 400, "bad_zoom");
        return;
    };
    if !ratio.is_finite() || ratio <= 0.0 {
        let _ = write_error(stream, 400, "bad_zoom");
        return;
    }
    if ratio < CAM_ZOOM_MIN as f64 || ratio > CAM_ZOOM_MAX as f64 {
        if let Ok(mut guard) = inner.lock() {
            push_log(
                &mut guard,
                "WARN",
                "E_CAM_ZOOM_REJECTED",
                format!("远程变焦请求 {ratio} 越界被拒（400 zoom_out_of_range），倍率保持不变"),
                Some(grant.role.clone()),
                Some("remote".into()),
            );
        }
        let _ = write_error(stream, 400, "zoom_out_of_range");
        return;
    }
    match camera.set_zoom(ratio as f32) {
        Ok(st) => {
            if let Ok(mut guard) = inner.lock() {
                push_log(
                    &mut guard,
                    "INFO",
                    "E_CAM_ZOOM",
                    format!("摄像头变焦倍率已更新为 {ratio} 并同步到所有观看端"),
                    Some(grant.role.clone()),
                    Some("remote".into()),
                );
            }
            let _ = write_json(stream, 200, &json!({"ok": true, "camera": camera_object(&st)}));
        }
        Err(_) => {
            let _ = write_error(stream, 400, "zoom_out_of_range");
        }
    }
}

fn handle_camera_switch<S: Write>(
    stream: &mut S,
    req: &HttpRequest,
    camera: PcCameraManager,
    grant: GrantRecord,
) {
    let st = camera.status();
    if !st.running || st.paused {
        let _ = write_error(stream, 409, "not_running");
        return;
    }
    let payload = match parse_body_json(req) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => {
            let _ = write_error(stream, 400, "bad_json");
            return;
        }
    };
    let lens = payload.get("lens").and_then(Value::as_str).unwrap_or("").trim();
    if lens.is_empty() {
        let _ = write_error(stream, 400, "bad_json");
        return;
    }
    if !matches!(lens, "front" | "back" | "external") {
        let _ = write_error(stream, 400, "bad_lens");
        return;
    }
    let _ = grant;
    // P0 仅单个 front 摄像头，任何切换请求都明确返回 lens_unavailable。
    let _ = write_error(stream, 400, "lens_unavailable");
}

fn handle_pause<S: Write>(
    stream: &mut S,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
    grant: GrantRecord,
) {
    if grant.role != "owner" {
        let _ = write_error(stream, 403, "owner_required");
        return;
    }
    let st = camera.status();
    if !st.running {
        let _ = write_error(stream, 409, "not_running");
        return;
    }
    if st.paused {
        let _ = write_json(stream, 200, &json!({"ok": true, "paused": true}));
        return;
    }
    let updated = camera.set_paused(true);
    if !updated.paused {
        let _ = write_error(stream, 503, "pause_failed");
        return;
    }
    if let Ok(mut guard) = inner.lock() {
        push_log(
            &mut guard,
            "INFO",
            "E_CAM_PAUSED",
            "PC 摄像头已被远程暂停，恢复需在本机确认",
            Some(grant.role.clone()),
            Some("remote".into()),
        );
    }
    let _ = write_json(stream, 200, &json!({"ok": true, "paused": true}));
}

fn handle_leave<S: Write>(
    stream: &mut S,
    _req: &HttpRequest,
    inner: Arc<Mutex<NodeInner>>,
    grant: GrantRecord,
) {
    let mut saved = false;
    if let Ok(mut guard) = inner.lock() {
        let before = guard.persisted.grants.len();
        guard.persisted.grants.retain(|g| g.token_hash != grant.token_hash);
        if guard.persisted.grants.len() != before {
            saved = true;
            push_log(
                &mut guard,
                "INFO",
                "E_CAM_LEAVE",
                "观看端已退出并撤销自身令牌",
                Some(grant.role.clone()),
                Some("remote".into()),
            );
        }
        if saved {
            let persisted = guard.persisted.clone();
            let data_dir = guard.data_dir.clone();
            let _ = save_persisted(&data_dir, &persisted);
        }
    }
    let _ = write_json(stream, 200, &json!({"ok": true}));
}

fn handle_revoke<S: Write>(
    stream: &mut S,
    req: &HttpRequest,
    inner: &Arc<Mutex<NodeInner>>,
    camera: &PcCameraManager,
    grant: GrantRecord,
) {
    if grant.role != "owner" {
        let _ = write_error(stream, 403, "owner_required");
        return;
    }
    let payload = match parse_body_json(req) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => {
            let _ = write_error(stream, 400, "bad_json");
            return;
        }
    };
    let all = payload.get("all").and_then(Value::as_bool).unwrap_or(false);
    let token = payload.get("token").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let fingerprint = payload
        .get("fingerprint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if !all && token.is_none() && fingerprint.is_none() {
        let _ = write_error(stream, 400, "missing_target");
        return;
    }
    let mut revoked = 0usize;
    if let Ok(mut guard) = inner.lock() {
        let before = guard.persisted.grants.len();
        if all {
            guard.persisted.grants.clear();
        } else if let Some(token) = token {
            let hash = sha256_hex(token.as_bytes());
            guard.persisted.grants.retain(|g| !constant_time_eq(&g.token_hash, &hash));
        } else if let Some(fp) = fingerprint {
            guard.persisted.grants.retain(|g| g.fingerprint != fp);
        }
        revoked = before.saturating_sub(guard.persisted.grants.len());
        push_log(
            &mut guard,
            "INFO",
            "E_CAM_GRANT_REVOKED",
            format!("Owner 撤销授权 {revoked} 条"),
            Some(grant.role.clone()),
            Some("remote".into()),
        );
        let persisted = guard.persisted.clone();
        let data_dir = guard.data_dir.clone();
        let _ = save_persisted(&data_dir, &persisted);
    }
    let _ = camera;
    let _ = write_json(stream, 200, &json!({"ok": true, "revoked": revoked}));
}

fn handle_snapshot<S: Write>(
    stream: &mut S,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
) {
    let st = camera.status();
    if st.paused {
        let _ = write_error(stream, 409, "paused");
        return;
    }
    if !st.running {
        let _ = write_error(stream, 409, "not_running");
        return;
    }
    let Some((jpeg, masked, timestamp, _seq)) = camera.latest_frame_for_quality("main") else {
        let _ = write_error(stream, 404, "no_snapshot");
        return;
    };
    if let Ok(mut guard) = inner.lock() {
        push_log(
            &mut guard,
            "INFO",
            "E_CAM_SNAPSHOT",
            format!("快照请求已处理：200 返回 JPEG（{} 字节{}）", jpeg.len(), if masked { "，隐私遮罩黑帧" } else { "" }),
            None,
            Some("remote".into()),
        );
    }
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nX-Timestamp: {}\r\nX-Masked: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        jpeg.len(),
        timestamp,
        if masked { "1" } else { "0" }
    );
    if stream.write_all(head.as_bytes()).is_ok() {
        let _ = stream.write_all(&jpeg);
        let _ = stream.flush();
    }
}

struct ViewerGuard {
    inner: Arc<Mutex<NodeInner>>,
    id: String,
}

impl Drop for ViewerGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.inner.lock() {
            if guard.viewers.remove(&self.id).is_some() {
                let remaining = guard.viewers.len();
                push_log(
                    &mut guard,
                    "INFO",
                    "E_CAM_VIEWER_LEAVE",
                    format!("观看端已断开，当前观看 {remaining}/{}", CAM_MAX_VIEWERS),
                    None,
                    Some("remote".into()),
                );
            }
        }
    }
}

fn handle_live<S: Read + Write>(
    stream: &mut S,
    req: &HttpRequest,
    stop: Arc<AtomicBool>,
    inner: Arc<Mutex<NodeInner>>,
    camera: PcCameraManager,
    grant: GrantRecord,
) {
    let quality_raw = req.query_get("quality").unwrap_or("auto");
    let quality = match quality_raw {
        "main" => "main",
        "sub" => "sub",
        "auto" | "" => "main",
        _ => {
            let _ = write_error(stream, 400, "bad_quality");
            return;
        }
    };
    let st = camera.status();
    if st.paused {
        let _ = write_error(stream, 409, "paused");
        return;
    }
    if !st.running {
        let _ = write_error(stream, 409, "not_running");
        return;
    }

    let viewer_id = format!("viewer-{}", uuid::Uuid::new_v4());
    {
        let mut guard = match inner.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        if guard.viewers.len() >= CAM_MAX_VIEWERS {
            push_log(
                &mut guard,
                "WARN",
                "E_CAM_VIEWER_LIMIT",
                format!("远程观看已满（{}/{}），新观看端已拒绝（too_many_viewers）", CAM_MAX_VIEWERS, CAM_MAX_VIEWERS),
                Some(grant.role.clone()),
                Some("remote".into()),
            );
            drop(guard);
            let _ = write_json(stream, 429, &json!({"error": "too_many_viewers", "maxViewers": CAM_MAX_VIEWERS}));
            return;
        }
        let platform = if req
            .header("user-agent")
            .map(|ua| ua.to_ascii_lowercase().contains("android") || ua.contains("okhttp"))
            .unwrap_or(false)
        {
            "android"
        } else {
            "pc"
        };
        guard.viewers.insert(
            viewer_id.clone(),
            ViewerInfo {
                id: viewer_id.clone(),
                name: format!("远程观看端（{}）", if platform == "android" { "Android" } else { "PC" }),
                platform: platform.into(),
                role: grant.role.clone(),
                connected_at: now_ms(),
                rtt_ms: 0,
                bitrate_kbps: st.bitrate_kbps,
                lens: "front".into(),
                zoom: st.zoom,
            },
        );
        let watching = guard.viewers.len();
        push_log(
            &mut guard,
            "INFO",
            "E_CAM_VIEWER_JOIN",
            format!("观看端已接入（{platform} / {}），当前观看 {watching}/{}", grant.role, CAM_MAX_VIEWERS),
            Some(grant.role.clone()),
            Some("remote".into()),
        );
    }
    let _guard = ViewerGuard {
        inner: inner.clone(),
        id: viewer_id.clone(),
    };

    let headers = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=quietsentry-frame\r\nCache-Control: no-cache, no-store\r\nPragma: no-cache\r\nConnection: close\r\n\r\n";
    if stream.write_all(headers.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    let mut last_sent = Instant::now() - Duration::from_secs(1);
    let frame_interval = Duration::from_millis(100); // 主/子码流目标 10 fps
    let mut last_hb_check = Instant::now() - Duration::from_secs(2);
    while !stop.load(Ordering::Relaxed) {
        if last_hb_check.elapsed() >= Duration::from_secs(1) {
            if let Ok(mut guard) = inner.lock() {
                refresh_heartbeat(&mut guard, &camera);
            }
            last_hb_check = Instant::now();
        }
        let st = camera.status();
        if st.paused || !st.running {
            break;
        }
        // 在无新帧时也按目标帧率重发最近帧：MJPEG 保持连续输出，同时能及时感知
        // 客户端断开并释放观看名额（PRD 要求断开后 1s 内归还）。
        if let Some((jpeg, masked, timestamp, _seq)) = camera.latest_frame_for_quality(quality) {
            let elapsed = last_sent.elapsed();
            if elapsed < frame_interval {
                thread::sleep(frame_interval - elapsed);
            }
            let part_head = format!(
                "--quietsentry-frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nX-Timestamp: {}\r\nX-Masked: {}\r\nX-Person-Boxes: \r\n\r\n",
                jpeg.len(),
                timestamp,
                if masked { "1" } else { "0" }
            );
            if stream.write_all(part_head.as_bytes()).is_err()
                || stream.write_all(&jpeg).is_err()
                || stream.write_all(b"\r\n").is_err()
                || stream.flush().is_err()
            {
                break;
            }
            last_sent = Instant::now();
            if let Ok(mut guard) = inner.lock() {
                if let Some(viewer) = guard.viewers.get_mut(&viewer_id) {
                    viewer.bitrate_kbps = (jpeg.len() as u32 * 8 * 10 / 1000).min(99_999);
                    viewer.zoom = st.zoom;
                }
            }
        }
        thread::sleep(Duration::from_millis(15));
    }
}

// ───────────────────────── Tauri 命令 ─────────────────────────

#[tauri::command]
pub fn pc_camera_node_start(
    manager: tauri::State<'_, PcCameraNodeManager>,
) -> Result<PcCameraNodeStatus, String> {
    manager.start()
}

#[tauri::command]
pub fn pc_camera_node_stop(manager: tauri::State<'_, PcCameraNodeManager>) -> PcCameraNodeStatus {
    manager.stop()
}

#[tauri::command]
pub fn pc_camera_node_status(manager: tauri::State<'_, PcCameraNodeManager>) -> PcCameraNodeStatus {
    manager.status()
}

#[tauri::command]
pub fn pc_camera_node_refresh_code(
    manager: tauri::State<'_, PcCameraNodeManager>,
) -> Result<PcCameraNodeStatus, String> {
    manager.refresh_pair_code()
}

#[tauri::command]
pub fn pc_camera_node_clear_grants(
    manager: tauri::State<'_, PcCameraNodeManager>,
) -> Result<PcCameraNodeStatus, String> {
    manager.clear_grants_local()
}

#[tauri::command]
pub fn pc_camera_node_logs(
    manager: tauri::State<'_, PcCameraNodeManager>,
    limit: Option<usize>,
) -> Vec<CameraLog> {
    manager.logs(limit)
}

// ───────────────────────── 单元测试 ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("quietsentry-node-test-{label}-{}", uuid::Uuid::new_v4()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn identity_and_tls_fingerprints_are_distinct_and_persisted() {
        let dir = temp_dir("identity");
        let first = load_or_create_persisted(&dir).expect("create");
        let second = load_or_create_persisted(&dir).expect("reload");
        assert_eq!(first.identity_fingerprint, second.identity_fingerprint);
        assert_eq!(first.tls_fingerprint, second.tls_fingerprint);
        assert_ne!(first.identity_fingerprint, first.tls_fingerprint);
        assert_eq!(first.identity_fingerprint.split(':').count(), 8);
        assert_eq!(first.tls_fingerprint.split(':').count(), 32);
        assert!(crate::cert_pin::normalize_pin_fingerprint(&first.tls_fingerprint).is_ok());
        assert_eq!(mdns_name_suffix(&first.identity_fingerprint).len(), 6);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pair_code_fail_lock_and_refresh_behavior() {
        let camera = PcCameraManager::new();
        let dir = temp_dir("pairguard");
        let manager = PcCameraNodeManager::new(camera, dir.clone());
        // 不启动监听，仅直接操作内部状态验证配对码冷却语义。
        {
            let mut inner = manager.inner.lock().unwrap();
            inner.running = true;
            issue_pair_code(&mut inner);
            assert_eq!(inner.pair_code.as_ref().unwrap().len(), 6);
            inner.pair_locked_until = now_ms() + 30_000;
        }
        let status = manager.status();
        assert!(status.pair_locked_until > now_ms());
        assert_eq!(status.pair_fail_streak, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    // ───────────── 节点 API 端到端契约测试（curl + 真实 HTTPS/mDNS） ─────────────

    use std::process::Command;

    struct HttpResult {
        status: u16,
        headers: String,
        body: Vec<u8>,
    }

    fn curl_bin() -> String {
        let system = r"C:\Windows\System32\curl.exe";
        if Path::new(system).exists() { system.to_string() } else { "curl.exe".to_string() }
    }

    fn parse_status(headers: &str) -> u16 {
        headers
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .unwrap_or(0)
    }

    fn curl_exchange(
        work: &Path,
        port: u16,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<&str>,
        max_time: u32,
        extras: &[&str],
    ) -> HttpResult {
        let unique = uuid::Uuid::new_v4();
        let header_path = work.join(format!("hdr-{unique}.txt"));
        let body_path = work.join(format!("body-{unique}.bin"));
        let url = format!("https://127.0.0.1:{port}{path}");
        let mut command = Command::new(curl_bin());
        command
            .arg("--silent")
            .arg("--show-error")
            .arg("--insecure")
            .arg("--connect-timeout")
            .arg("3")
            .arg("--max-time")
            .arg(max_time.to_string())
            .arg("--request")
            .arg(method)
            .arg("--dump-header")
            .arg(&header_path)
            .arg("--output")
            .arg(&body_path);
        if let Some(token) = token {
            command.arg("--header").arg(format!("X-Auth-Token: {token}"));
        }
        if let Some(body) = body {
            command.arg("--header").arg("Content-Type: application/json").arg("--data-binary").arg(body);
        }
        for extra in extras {
            command.arg(extra);
        }
        command.arg(url);
        let _ = command.output();
        let headers = fs::read_to_string(&header_path).unwrap_or_default();
        let body_bytes = fs::read(&body_path).unwrap_or_default();
        let _ = fs::remove_file(&header_path);
        let _ = fs::remove_file(&body_path);
        HttpResult { status: parse_status(&headers), headers, body: body_bytes }
    }

    fn http_get(port: u16, path: &str) -> HttpResult {
        let work = std::env::temp_dir();
        let unique = uuid::Uuid::new_v4();
        let header_path = work.join(format!("hdr-http-{unique}.txt"));
        let body_path = work.join(format!("body-http-{unique}.bin"));
        let url = format!("http://127.0.0.1:{port}{path}");
        let _ = Command::new(curl_bin())
            .arg("--silent")
            .arg("--show-error")
            .arg("--max-time")
            .arg("5")
            .arg("--dump-header")
            .arg(&header_path)
            .arg("--output")
            .arg(&body_path)
            .arg(url)
            .output();
        let headers = fs::read_to_string(&header_path).unwrap_or_default();
        let body = fs::read(&body_path).unwrap_or_default();
        let _ = fs::remove_file(&header_path);
        let _ = fs::remove_file(&body_path);
        HttpResult { status: parse_status(&headers), headers, body }
    }

    fn json_of(result: &HttpResult) -> Value {
        serde_json::from_slice(&result.body).unwrap_or_else(|error| {
            panic!("响应不是 JSON: {error}; body={}", String::from_utf8_lossy(&result.body))
        })
    }

    fn client_key() -> (String, String) {
        let secret = SecretKey::random(&mut OsRng);
        let der = secret.public_key().to_public_key_der().unwrap();
        (STANDARD.encode(der.as_bytes()), client_fingerprint_from_spki(der.as_bytes()))
    }

    #[test]
    fn node_api_contract_end_to_end() {
        let dir = temp_dir("e2e");
        let camera = PcCameraManager::new();
        let sample_jpeg = crate::pc_camera::make_black_jpeg(640, 480).unwrap();
        camera.inject_test_frame(sample_jpeg.clone(), false);
        let manager = PcCameraNodeManager::new(camera.clone(), dir.clone());

        // 默认关闭：不监听、不广播。
        let idle = manager.status();
        assert!(!idle.node_running);
        assert!(!idle.mdns_registered);
        assert_eq!(idle.max_viewers, 5);
        assert!(!idle.upnp_enabled);

        let started = manager.start().expect("节点启动失败");
        assert!(started.node_running);
        assert!((HTTP_PORT_START..=HTTP_PORT_END).contains(&started.http_port));
        assert!((HTTPS_PORT_START..=HTTPS_PORT_END).contains(&started.https_port));
        assert!(started.mdns_registered, "mDNS 注册失败: {:?}", started.last_error);
        assert_eq!(started.mdns_name, format!("QuietSentry-{}", mdns_name_suffix(&started.identity_fingerprint)));
        assert_eq!(started.pair_code.len(), 6);
        assert_ne!(started.identity_fingerprint, started.tls_fingerprint);
        assert!(started.qr_payload.starts_with("quietsentry://pair?host="));
        assert!(started.qr_payload.contains(&format!("port={}", started.http_port)));
        assert!(started.qr_payload.contains(&format!("fp={}", started.identity_fingerprint)));
        assert!(!started.qr_payload.contains("token"));
        let http_port = started.http_port;
        let https_port = started.https_port;

        // HTTP 端口仅开放 /api/info，其余 403 https_required。
        let info_http = http_get(http_port, "/api/info");
        assert_eq!(info_http.status, 200);
        let info_json = json_of(&info_http);
        assert_eq!(info_json["id"], started.identity_fingerprint);
        assert_eq!(info_json["tlsPort"], https_port);
        assert_eq!(info_json["tlsFingerprint"], started.tls_fingerprint);
        assert_eq!(info_json["model"], "PC Camera");
        assert_eq!(info_json["hasOwner"], false);
        let status_http = http_get(http_port, "/api/status");
        assert_eq!(status_http.status, 403);
        assert_eq!(json_of(&status_http)["error"], "https_required");
        let pair_http = http_get(http_port, "/api/pair");
        assert_eq!(pair_http.status, 403);

        // HTTPS：info 免令牌；敏感接口缺令牌 401 unauthorized。
        let info_https = curl_exchange(&dir, https_port, "GET", "/api/info", None, None, 5, &[]);
        assert_eq!(info_https.status, 200);
        assert_eq!(json_of(&info_https)["id"], started.identity_fingerprint);
        let no_token = curl_exchange(&dir, https_port, "GET", "/api/status", None, None, 5, &[]);
        assert_eq!(no_token.status, 401);
        assert_eq!(json_of(&no_token)["error"], "unauthorized");

        // TLS 公钥 pin：正确 pin 通过，错误 pin 失败。
        let correct_pin = crate::cert_pin::pinned_pubkey_value(&started.tls_fingerprint).unwrap();
        let good_pin = curl_exchange(&dir, https_port, "GET", "/api/info", None, None, 5, &["--pinnedpubkey", &correct_pin]);
        assert_eq!(good_pin.status, 200);
        let bad_pin = crate::cert_pin::pinned_pubkey_value(
            "00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
        )
        .unwrap();
        let bad_pin_result = curl_exchange(&dir, https_port, "GET", "/api/info", None, None, 3, &["--pinnedpubkey", &bad_pin]);
        assert_eq!(bad_pin_result.status, 0, "错误 pin 不应返回 HTTP 响应");

        // 配对前置校验。
        let (client_key_b64, client_fp) = client_key();
        let bad_json = curl_exchange(&dir, https_port, "POST", "/api/pair", None, Some("{bad"), 5, &[]);
        assert_eq!(bad_json.status, 400);
        assert_eq!(json_of(&bad_json)["error"], "bad_json");
        let missing_key = curl_exchange(&dir, https_port, "POST", "/api/pair", None, Some(r#"{"code":"123456"}"#), 5, &[]);
        assert_eq!(missing_key.status, 400);
        assert_eq!(json_of(&missing_key)["error"], "missing_public_key");
        let recovery_body = format!(r#"{{"publicKey":"{client_key_b64}","code":"123456","recoveryCode":"123456"}}"#);
        let recovery = curl_exchange(&dir, https_port, "POST", "/api/pair", None, Some(&recovery_body), 5, &[]);
        assert_eq!(recovery.status, 403);
        assert_eq!(json_of(&recovery)["error"], "invalid_recovery");
        let invite_body = format!(r#"{{"publicKey":"{client_key_b64}","code":"123456","invite":"AbCdEfGhIjKlMnOpQrStUv"}}"#);
        let invite = curl_exchange(&dir, https_port, "POST", "/api/pair", None, Some(&invite_body), 5, &[]);
        assert_eq!(invite.status, 403);
        assert_eq!(json_of(&invite)["error"], "invalid_invite");

        // 错误配对码连续 5 次 → pair_locked + retryAfterSec；冷却期正确码也拒绝。
        for attempt in 0..5 {
            let body = format!(r#"{{"publicKey":"{client_key_b64}","code":"000000"}}"#);
            let result = curl_exchange(&dir, https_port, "POST", "/api/pair", None, Some(&body), 5, &[]);
            assert_eq!(result.status, 403);
            let payload = json_of(&result);
            if attempt < 4 {
                assert_eq!(payload["error"], "invalid_code");
            } else {
                assert_eq!(payload["error"], "pair_locked");
                assert_eq!(payload["retryAfterSec"], 30);
            }
        }
        let locked = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{client_key_b64}","code":"{}"}}"#, manager.status().pair_code)),
            5,
            &[],
        );
        assert_eq!(locked.status, 403);
        assert_eq!(json_of(&locked)["error"], "pair_locked");
        // 测试加速：清除冷却，保留原配对码。
        {
            let mut inner = manager.inner.lock().unwrap();
            inner.pair_locked_until = 0;
            inner.pair_fail_streak = 0;
        }

        let code = manager.status().pair_code;
        let pair_ok = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{client_key_b64}","code":"{code}"}}"#)),
            5,
            &[],
        );
        assert_eq!(pair_ok.status, 200, "配对失败: {}", String::from_utf8_lossy(&pair_ok.body));
        let paired = json_of(&pair_ok);
        let mut owner_token = paired["token"].as_str().unwrap().to_string();
        assert_eq!(paired["role"], "owner");
        assert_eq!(paired["fingerprint"], client_fp);
        assert_eq!(paired["expiresAt"], 0);
        let persisted_public = load_or_create_persisted(&dir).unwrap().identity_public_key_b64;
        assert_eq!(paired["serverPublicKey"], persisted_public);
        // 配对码一次性：原码再次配对失败。
        let reuse = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{client_key_b64}","code":"{code}"}}"#)),
            5,
            &[],
        );
        assert_eq!(reuse.status, 403);
        assert_eq!(json_of(&reuse)["error"], "invalid_code");

        // 刷新配对码并让同一客户端重配：角色保持 owner，不占新名额。
        manager.refresh_pair_code().unwrap();
        let code2 = manager.status().pair_code;
        let re_pair = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{client_key_b64}","code":"{code2}"}}"#)),
            5,
            &[],
        );
        assert_eq!(re_pair.status, 200);
        assert_eq!(json_of(&re_pair)["role"], "owner");
        owner_token = json_of(&re_pair)["token"].as_str().unwrap().to_string();
        assert_eq!(manager.status().grants, 1);

        // 第二客户端为 member；继续配对至 5 个授权上限，第 6 个被拒绝。
        let (member_key_b64, member_fp) = client_key();
        manager.refresh_pair_code().unwrap();
        let member_pair = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{member_key_b64}","code":"{}"}}"#, manager.status().pair_code)),
            5,
            &[],
        );
        assert_eq!(member_pair.status, 200);
        let member_json = json_of(&member_pair);
        assert_eq!(member_json["role"], "member");
        let member_token = member_json["token"].as_str().unwrap().to_string();
        let mut extra_fps = Vec::new();
        for _ in 0..3 {
            let (key_b64, fp) = client_key();
            manager.refresh_pair_code().unwrap();
            let result = curl_exchange(
                &dir,
                https_port,
                "POST",
                "/api/pair",
                None,
                Some(&format!(r#"{{"publicKey":"{key_b64}","code":"{}"}}"#, manager.status().pair_code)),
                5,
                &[],
            );
            assert_eq!(result.status, 200);
            assert_eq!(json_of(&result)["role"], "member");
            extra_fps.push(fp);
        }
        assert_eq!(manager.status().grants, 5);
        let (sixth_key_b64, _) = client_key();
        manager.refresh_pair_code().unwrap();
        let sixth_code = manager.status().pair_code;
        let limit = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{sixth_key_b64}","code":"{sixth_code}"}}"#)),
            5,
            &[],
        );
        assert_eq!(limit.status, 403);
        assert_eq!(json_of(&limit)["error"], "limit_reached");

        // /api/status：21 字段，含 camera；grants=5。
        let status_res = curl_exchange(&dir, https_port, "GET", "/api/status", Some(&owner_token), None, 5, &[]);
        assert_eq!(status_res.status, 200);
        let st = json_of(&status_res);
        let obj = st.as_object().unwrap();
        assert_eq!(obj.len(), 21, "status 必须为 21 字段：{:?}", obj.keys().collect::<Vec<_>>());
        assert_eq!(st["grants"], 5);
        assert_eq!(st["maxViewers"], 5);
        assert_eq!(st["integration"], false);
        assert_eq!(st["stoppedReason"], "none");
        assert_eq!(st["camera"]["lens"], "front");
        assert_eq!(st["camera"]["canSwitch"], false);
        assert_eq!(st["camera"]["zoomSupported"], true);
        assert_eq!(st["camera"]["zoomMin"], 1.0);
        assert_eq!(st["camera"]["zoomMax"], 4.0);
        assert_eq!(st["heartbeatAt"].as_u64().unwrap() > 0, true);

        // /api/camera 与 /api/camera/zoom 边界（越界不收敛、不改倍率）。
        let cam = curl_exchange(&dir, https_port, "GET", "/api/camera", Some(&owner_token), None, 5, &[]);
        assert_eq!(cam.status, 200);
        assert_eq!(json_of(&cam)["running"], true);
        let zoom_ok = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/zoom",
            Some(&owner_token),
            Some(r#"{"ratio":2.0}"#),
            5,
            &[],
        );
        assert_eq!(zoom_ok.status, 200);
        assert_eq!(json_of(&zoom_ok)["camera"]["zoom"], 2.0);
        let zoom_bad = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/zoom",
            Some(&owner_token),
            Some(r#"{"ratio":4.5}"#),
            5,
            &[],
        );
        assert_eq!(zoom_bad.status, 400);
        assert_eq!(json_of(&zoom_bad)["error"], "zoom_out_of_range");
        assert_eq!(camera.status().zoom, 2.0, "越界不得收敛或改倍率");
        let zoom_bad_type = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/zoom",
            Some(&owner_token),
            Some(r#"{"ratio":"2"}"#),
            5,
            &[],
        );
        assert_eq!(zoom_bad_type.status, 400);
        assert_eq!(json_of(&zoom_bad_type)["error"], "bad_zoom");
        let zoom_low = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/zoom",
            Some(&owner_token),
            Some(r#"{"ratio":0.5}"#),
            5,
            &[],
        );
        assert_eq!(zoom_low.status, 400);
        assert_eq!(json_of(&zoom_low)["error"], "zoom_out_of_range");
        let switch = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/switch",
            Some(&owner_token),
            Some(r#"{"lens":"back"}"#),
            5,
            &[],
        );
        assert_eq!(switch.status, 400);
        assert_eq!(json_of(&switch)["error"], "lens_unavailable");

        // 遮罩：snapshot 200 黑帧 + X-Masked: 1；live 不断流输出黑帧。
        camera.set_masked(true);
        camera.inject_test_frame(sample_jpeg.clone(), true);
        let snap_mask = curl_exchange(&dir, https_port, "GET", "/api/snapshot", Some(&owner_token), None, 5, &[]);
        assert_eq!(snap_mask.status, 200);
        assert!(snap_mask.headers.to_ascii_lowercase().contains("x-masked: 1"));
        assert_eq!(&snap_mask.body[0..2], &[0xff, 0xd8]);
        let live_mask = curl_exchange(&dir, https_port, "GET", "/api/live?quality=main", Some(&owner_token), None, 1, &[]);
        assert_eq!(live_mask.status, 200);
        let live_mask_text = String::from_utf8_lossy(&live_mask.body);
        assert!(live_mask_text.contains("--quietsentry-frame"));
        assert!(live_mask_text.contains("X-Masked: 1"));
        let status_masked = curl_exchange(&dir, https_port, "GET", "/api/status", Some(&owner_token), None, 5, &[]);
        assert_eq!(json_of(&status_masked)["masked"], true);
        camera.set_masked(false);
        camera.inject_test_frame(sample_jpeg.clone(), false);

        // 5 路并发观看，第 6 路 429 too_many_viewers；断开后名额归还。
        let handles: Vec<_> = (0..5)
            .map(|_| {
                let dir = dir.clone();
                let token = owner_token.clone();
                thread::spawn(move || {
                    curl_exchange(&dir, https_port, "GET", "/api/live?quality=sub", Some(&token), None, 3, &[])
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(800));
        let sixth = curl_exchange(&dir, https_port, "GET", "/api/live?quality=main", Some(&owner_token), None, 1, &[]);
        assert_eq!(sixth.status, 429);
        let sixth_json = json_of(&sixth);
        assert_eq!(sixth_json["error"], "too_many_viewers");
        assert_eq!(sixth_json["maxViewers"], 5);
        for handle in handles {
            let result = handle.join().unwrap();
            assert_eq!(result.status, 200);
        }
        let mut released = false;
        for _ in 0..20 {
            if manager.status().watching == 0 {
                released = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        assert!(released, "观看连接断开后 1s 内应归还名额");

        // 暂停：Member 403 owner_required；Owner 200；新 live/snapshot/zoom/switch 均拒绝；本机恢复。
        let pause_member = curl_exchange(&dir, https_port, "POST", "/api/pause", Some(&member_token), None, 5, &[]);
        assert_eq!(pause_member.status, 403);
        assert_eq!(json_of(&pause_member)["error"], "owner_required");
        let pause_owner = curl_exchange(&dir, https_port, "POST", "/api/pause", Some(&owner_token), None, 5, &[]);
        assert_eq!(pause_owner.status, 200);
        assert_eq!(json_of(&pause_owner)["paused"], true);
        let pause_again = curl_exchange(&dir, https_port, "POST", "/api/pause", Some(&owner_token), None, 5, &[]);
        assert_eq!(pause_again.status, 200);
        let live_paused = curl_exchange(&dir, https_port, "GET", "/api/live?quality=main", Some(&owner_token), None, 3, &[]);
        assert_eq!(live_paused.status, 409);
        assert_eq!(json_of(&live_paused)["error"], "paused");
        let snap_paused = curl_exchange(&dir, https_port, "GET", "/api/snapshot", Some(&owner_token), None, 5, &[]);
        assert_eq!(snap_paused.status, 409);
        assert_eq!(json_of(&snap_paused)["error"], "paused");
        let zoom_paused = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/zoom",
            Some(&owner_token),
            Some(r#"{"ratio":1.5}"#),
            5,
            &[],
        );
        assert_eq!(zoom_paused.status, 409);
        assert_eq!(json_of(&zoom_paused)["error"], "not_running");
        let switch_paused = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/camera/switch",
            Some(&owner_token),
            Some(r#"{"lens":"front"}"#),
            5,
            &[],
        );
        assert_eq!(switch_paused.status, 409);
        assert_eq!(json_of(&switch_paused)["error"], "not_running");
        let status_paused = curl_exchange(&dir, https_port, "GET", "/api/status", Some(&owner_token), None, 5, &[]);
        assert_eq!(json_of(&status_paused)["paused"], true);
        camera.set_paused(false);
        camera.inject_test_frame(sample_jpeg.clone(), false);
        let snap_resumed = curl_exchange(&dir, https_port, "GET", "/api/snapshot", Some(&owner_token), None, 5, &[]);
        assert_eq!(snap_resumed.status, 200);

        // 兼容端点：events 空、integration 关闭、不支持控制 501、thumbnail/clip 404。
        let events = curl_exchange(&dir, https_port, "GET", "/api/events?limit=50", Some(&owner_token), None, 5, &[]);
        assert_eq!(events.status, 200);
        let events_json = json_of(&events);
        assert_eq!(events_json["events"], json!([]));
        assert!(events_json["nextCursor"].is_null());
        let integration = curl_exchange(&dir, https_port, "GET", "/api/integration", Some(&owner_token), None, 5, &[]);
        assert_eq!(integration.status, 200);
        assert_eq!(json_of(&integration)["enabled"], false);
        for path in ["/api/siren", "/api/torch", "/api/talk", "/api/integration/disable"] {
            let unsupported = curl_exchange(&dir, https_port, "POST", path, Some(&owner_token), None, 5, &[]);
            assert_eq!(unsupported.status, 501, "path={path}");
            assert_eq!(json_of(&unsupported)["error"], "unsupported_on_pc");
        }
        let thumbnail = curl_exchange(&dir, https_port, "GET", "/api/thumbnail?id=1", Some(&owner_token), None, 5, &[]);
        assert_eq!(thumbnail.status, 404);
        assert_eq!(json_of(&thumbnail)["error"], "not_found");

        // 授权管理：leave 撤销自身；revoke 仅 Owner；缺目标 400；按指纹撤销；全部撤销后令牌失效。
        let leave = curl_exchange(&dir, https_port, "POST", "/api/leave", Some(&member_token), None, 5, &[]);
        assert_eq!(leave.status, 200);
        assert_eq!(manager.status().grants, 4);
        let revoke_member = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/revoke",
            Some(&member_token),
            Some(r#"{"all":true}"#),
            5,
            &[],
        );
        assert_eq!(revoke_member.status, 401);
        let revoke_missing = curl_exchange(&dir, https_port, "POST", "/api/revoke", Some(&owner_token), Some("{}"), 5, &[]);
        assert_eq!(revoke_missing.status, 400);
        assert_eq!(json_of(&revoke_missing)["error"], "missing_target");
        let revoke_fp = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/revoke",
            Some(&owner_token),
            Some(&format!(r#"{{"fingerprint":"{}"}}"#, extra_fps[0])),
            5,
            &[],
        );
        assert_eq!(revoke_fp.status, 200);
        assert_eq!(json_of(&revoke_fp)["revoked"], 1);
        let revoke_all = curl_exchange(
            &dir,
            https_port,
            "POST",
            "/api/revoke",
            Some(&owner_token),
            Some(r#"{"all":true}"#),
            5,
            &[],
        );
        assert_eq!(revoke_all.status, 200);
        assert_eq!(manager.status().grants, 0);
        let after_revoke = curl_exchange(&dir, https_port, "GET", "/api/status", Some(&owner_token), None, 5, &[]);
        assert_eq!(after_revoke.status, 401);

        // 停止：1s 内关闭监听与注销 mDNS。
        let stop_started = Instant::now();
        let stopped = manager.stop();
        let stop_elapsed = stop_started.elapsed();
        assert!(stop_elapsed.as_millis() < 1000, "停止耗时 {} ms 超过 1s", stop_elapsed.as_millis());
        assert!(!stopped.node_running);
        assert!(!stopped.mdns_registered);
        let addr = format!("127.0.0.1:{http_port}").parse().unwrap();
        assert!(TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_err(), "停止后监听端口仍可连接");

        // 重启复用原端口/身份/TLS 指纹。
        let manager2 = PcCameraNodeManager::new(camera.clone(), dir.clone());
        let restarted = manager2.start().expect("重启失败");
        assert_eq!(restarted.http_port, http_port);
        assert_eq!(restarted.https_port, https_port);
        assert_eq!(restarted.identity_fingerprint, started.identity_fingerprint);
        assert_eq!(restarted.tls_fingerprint, started.tls_fingerprint);
        assert!(!restarted.port_changed);
        let _ = manager2.stop();

        let _ = fs::remove_dir_all(&dir);
    }

    // ───────────── 真实 5 路远程观看长稳（T09054 / NFR-PCM-10）─────────────

    #[test]
    #[ignore = "真实多路远程观看长稳：QS_SOAK_VIEWERS(默认5) × QS_SOAK_SECONDS(默认600)，需本机真实摄像头与 curl"]
    fn real_node_five_viewer_soak() {
        let viewers: usize = std::env::var("QS_SOAK_VIEWERS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(5);
        let soak_secs: u64 = std::env::var("QS_SOAK_SECONDS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(600);
        let dir = temp_dir("soak5");
        let camera = PcCameraManager::new();
        let devices = camera.list_devices();
        assert!(!devices.is_empty(), "本机未检测到摄像头");
        println!("pid={} viewers={} soak_seconds={}", std::process::id(), viewers, soak_secs);
        // 注意：不使用异步 prewarm（与 enable 并发抢占句柄池），直接启用并等首帧。
        camera.enable(Some(devices[0].index)).expect("打开摄像头失败");
        let opened = Instant::now();
        while opened.elapsed() < Duration::from_secs(5) {
            if camera.snapshot().is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(camera.snapshot().is_ok(), "5s 内真实摄像头未出帧");
        println!("first_frame_wait_ms={}", opened.elapsed().as_millis());

        let manager = PcCameraNodeManager::new(camera.clone(), dir.clone());
        let started = manager.start().expect("节点启动失败");
        let port = started.https_port;
        let lan_ip = detect_local_ipv4();
        println!("https_port={port} lan_ip={lan_ip}");
        let cam_now = camera.status();
        println!(
            "camera_after_node_start running={} enabled={} paused={} fps={} seq={} err={:?}",
            cam_now.running,
            cam_now.enabled,
            cam_now.paused,
            cam_now.actual_fps,
            cam_now.frame_seq,
            cam_now.last_error.as_ref().map(|error| format!("{} {}", error.code, error.message))
        );

        // 配对获得 Owner 令牌（真实 HTTPS /api/pair）
        let (key_b64, _fp) = client_key();
        let code = manager.status().pair_code;
        let pair = curl_exchange(
            &dir,
            port,
            "POST",
            "/api/pair",
            None,
            Some(&format!(r#"{{"publicKey":"{key_b64}","code":"{code}"}}"#)),
            5,
            &[],
        );
        assert_eq!(pair.status, 200, "配对失败: {}", String::from_utf8_lossy(&pair.body));
        let token = json_of(&pair)["token"].as_str().unwrap().to_string();

        // LAN IP 单路首帧时延（本机经局域网地址接入，非跨设备 Wi-Fi 终端）
        let lan_out = Command::new(curl_bin())
            .arg("--silent")
            .arg("--insecure")
            .arg("--connect-timeout")
            .arg("3")
            .arg("--max-time")
            .arg("3")
            .arg("--output")
            .arg("NUL")
            .arg("--write-out")
            .arg("%{http_code} %{time_starttransfer} %{size_download}")
            .arg("--header")
            .arg(format!("X-Auth-Token: {token}"))
            .arg(format!("https://{lan_ip}:{port}/api/live?quality=main"))
            .output();
        if let Ok(out) = lan_out {
            println!("lan_first_frame http_code_ttfb_size={}", String::from_utf8_lossy(&out.stdout).trim());
        }

        // 并发 N 路主码流（10 fps 持续输出），curl 以 NUL 丢弃响应体避免落盘
        let soak_start = Instant::now();
        let mut children = Vec::new();
        for _ in 0..viewers {
            let child = Command::new(curl_bin())
                .arg("--silent")
                .arg("--show-error")
                .arg("--insecure")
                .arg("--connect-timeout")
                .arg("3")
                .arg("--max-time")
                .arg(soak_secs.to_string())
                .arg("--output")
                .arg("NUL")
                .arg("--write-out")
                .arg("%{http_code} %{time_starttransfer} %{time_total} %{size_download} %{speed_download}")
                .arg("--header")
                .arg(format!("X-Auth-Token: {token}"))
                .arg("--header")
                .arg("User-Agent: QuietSentrySoakViewer/1.0")
                .arg(format!("https://127.0.0.1:{port}/api/live?quality=main"))
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .expect("curl 启动失败");
            children.push(child);
        }

        // 每 30s 采样：观看端数、相机帧率/帧序号
        let mut next_sample = 30u64;
        loop {
            thread::sleep(Duration::from_secs(1));
            let elapsed = soak_start.elapsed().as_secs();
            if elapsed >= soak_secs + 10 {
                break;
            }
            if elapsed >= next_sample {
                let st = manager.status();
                let cam = camera.status();
                println!(
                    "t={elapsed}s watching={} max_viewers={} fps={} seq={} bitrate_kbps={} err={:?}",
                    st.watching,
                    st.max_viewers,
                    cam.actual_fps,
                    cam.frame_seq,
                    cam.bitrate_kbps,
                    cam.last_error.as_ref().map(|error| error.code.clone())
                );
                next_sample += 30;
            }
        }

        let mut first_frames = Vec::new();
        for (index, child) in children.into_iter().enumerate() {
            let out = child.wait_with_output().expect("curl 等待失败");
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            println!("viewer{index} exit_code={:?} metrics={text}", out.status.code());
            let parts: Vec<&str> = text.split_whitespace().collect();
            assert_eq!(parts.len(), 5, "viewer{index} 指标不完整: {text}");
            let http_code: u16 = parts[0].parse().unwrap_or(0);
            let ttfb_ms: f64 = parts[1].parse().unwrap_or(f64::INFINITY) * 1000.0;
            let total_s: f64 = parts[2].parse().unwrap_or(0.0);
            let size_bytes: f64 = parts[3].parse().unwrap_or(0.0);
            assert_eq!(http_code, 200, "viewer{index} 首包必须 200，实际 {http_code}");
            assert!(ttfb_ms <= 2000.0, "viewer{index} 首帧 {ttfb_ms:.0}ms 超过 2.0s");
            assert!(
                total_s >= soak_secs as f64 - 2.0,
                "viewer{index} 连接提前结束（{total_s:.1}s < {soak_secs}s）"
            );
            assert!(
                size_bytes >= soak_secs as f64 * 10.0 * 1024.0,
                "viewer{index} 接收字节 {size_bytes:.0} 过少（预期 ≥10 fps × 1 KB/帧）"
            );
            first_frames.push(ttfb_ms);
        }
        first_frames.sort_by(|a, b| a.partial_cmp(b).unwrap());
        println!("first_frame_ms_sorted={first_frames:?}");

        let mut released = false;
        for _ in 0..50 {
            if manager.status().watching == 0 {
                released = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        assert!(released, "观看连接断开后 5s 内应归还全部名额");
        let stop_started = Instant::now();
        let _ = manager.stop();
        println!("stop_ms={}", stop_started.elapsed().as_millis());
        camera.disable();
        let _ = fs::remove_dir_all(&dir);
        println!("soak5_done");
    }
}