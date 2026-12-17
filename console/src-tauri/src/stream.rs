use base64::Engine as _;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, State};

use crate::reconnect::{classify_disconnect, next_backoff};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MjpegEndpoint {
    pub url: String,
    pub content_type: String,
    pub transport: String,
    pub stream: String,
}

/// QuietSentry Android 端主/子/自动码流端点；只有 HTTPS 端口可生成可播放地址。
/// 设备端实际路由是 `/api/live?quality=main|sub|auto`；`/api/stream/*.mjpeg` 并不存在（F-03）。
/// Content-Type 的 boundary 与设备端 `DeviceServer.BOUNDARY` 一致：`quietsentry-frame`。
pub fn build_mjpeg_endpoint(host: &str, port: u16, stream: &str) -> Result<MjpegEndpoint, String> {
    let host = host.trim();
    if host.is_empty() {
        return Err("设备地址为空".into());
    }
    if host.contains("://") || host.contains('/') || host.contains('?') {
        return Err("设备地址只能是主机名或 IP，不含协议、路径或查询串".into());
    }
    if port == 0 || port == 80 || port == 8080 {
        return Err("HTTP-only 端口不提供 MJPEG 流".into());
    }
    let stream = match stream {
        "main" | "sub" | "auto" => stream,
        _ => return Err("码流只能是 main、sub 或 auto".into()),
    };
    Ok(MjpegEndpoint {
        url: format!("https://{host}:{port}/api/live?quality={stream}"),
        content_type: format!("multipart/x-mixed-replace; boundary={REAL_DEVICE_BOUNDARY}"),
        transport: "HTTPS".into(),
        stream: stream.into(),
    })
}

/// MJPEG 分帧解析器：跨 chunk 分帧由单元测试锁定，拉流任务直接复用。
#[derive(Debug, Default)]
pub struct MjpegBoundaryParser {
    boundary: Vec<u8>,
    buffer: Vec<u8>,
}

#[allow(dead_code)]
impl MjpegBoundaryParser {
    pub fn new(boundary: &str) -> Self {
        Self {
            boundary: format!("--{boundary}").into_bytes(),
            buffer: Vec::new(),
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<Vec<u8>> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();
        loop {
            let Some(start) = find(&self.buffer, &self.boundary) else {
                break;
            };
            let body_start = start + self.boundary.len();
            let Some(next) = find(&self.buffer[body_start..], &self.boundary) else {
                break;
            };
            let part = &self.buffer[body_start..body_start + next];
            if let Some(jpeg) = extract_jpeg(part) {
                frames.push(jpeg.to_vec());
            }
            self.buffer.drain(..body_start + next);
        }
        frames
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn extract_jpeg(part: &[u8]) -> Option<&[u8]> {
    let start = part.windows(2).position(|w| w == [0xFF, 0xD8])?;
    let end = part[start..]
        .windows(2)
        .position(|w| w == [0xFF, 0xD9])?
        + start
        + 2;
    Some(&part[start..end])
}

#[tauri::command]
pub fn mjpeg_endpoint(host: String, port: u16, stream: String) -> Result<MjpegEndpoint, String> {
    build_mjpeg_endpoint(&host, port, &stream)
}

// ───────────────────────── 拉流任务（T07155） ─────────────────────────
//
// 每台真机一条独立线程 + 一个 curl 子进程，互不排队：T07048 的 1.5s 轮询
// 在多机同时在线时会串行 await，第二台必须等第一台拉完快照。这里改成
// 常连 `/api/live`，帧率由设备端推送决定，前端只在「未在拉流」时降级轮询。

/// 一次拉流会话；`id` 用于区分同地址的新旧会话，避免旧线程退出时误删新会话。
struct StreamSession {
    id: u64,
    stop: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
}

/// 拉流注册表：以 `host:port` 为键，同一设备只允许一条拉流线程。
#[derive(Default, Clone)]
pub struct StreamRegistry {
    sessions: Arc<Mutex<HashMap<String, StreamSession>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FramePayload {
    host: String,
    port: u16,
    stream: String,
    jpeg_base64: String,
    byte_length: usize,
    captured_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamStatePayload {
    host: String,
    port: u16,
    state: String,
    reason: String,
    delay_ms: u64,
    attempt: u32,
}

const FRAME_EVENT: &str = "real-device-frame";
const STREAM_STATE_EVENT: &str = "real-device-stream";
/// 必须与 Android `DeviceServer.BOUNDARY` 一致（`quietsentry-frame`）。
/// 写错不会报错，只会让分帧永远为空、画面停在快照兜底。
const REAL_DEVICE_BOUNDARY: &str = "quietsentry-frame";
/// 会话序号只增不减，避免用地址当 id 时被复用；旧线程退出时据此判断是否误删新会话。
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);
/// 每台设备最多 12.5 fps 送往前端：设备端 25fps 的帧全部计数，
/// 但 WebView 每帧都重排整张卡片没有意义，节流后 UI 与 IPC 都轻得多。
const FRAME_EMIT_INTERVAL: Duration = Duration::from_millis(80);

fn stream_key(host: &str, port: u16) -> String {
    format!("{host}:{port}")
}

fn validate_stream(stream: &str) -> Result<(), String> {
    match stream {
        // auto：设备端先走主码流、写不动再降子码流，避免热降载时子码流无帧
        "main" | "sub" | "auto" => Ok(()),
        _ => Err("码流只能是 main、sub 或 auto".to_string()),
    }
}

/// 帧节流判定：首帧必发，之后至少间隔 `FRAME_EMIT_INTERVAL`。
fn should_emit(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|previous| now.duration_since(previous) >= FRAME_EMIT_INTERVAL)
}

fn emit_state(app: &AppHandle, host: &str, port: u16, state: &str, reason: &str, delay_ms: u64, attempt: u32) {
    let _ = app.emit(
        STREAM_STATE_EVENT,
        StreamStatePayload {
            host: host.to_string(),
            port,
            state: state.to_string(),
            reason: reason.to_string(),
            delay_ms,
            attempt,
        },
    );
}

fn sleep_interruptible(total: Duration, stop: &AtomicBool) {
    let step = Duration::from_millis(100);
    let mut waited = Duration::ZERO;
    while waited < total {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let slice = step.min(total - waited);
        thread::sleep(slice);
        waited += slice;
    }
}

fn kill_child(slot: &Arc<Mutex<Option<Child>>>) {
    if let Some(mut child) = slot.lock().ok().and_then(|mut guard| guard.take()) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 拉流期间令牌临时配置的生命周期：curl 解析配置前删文件可能让它读不到令牌，
/// 因此统一在子进程结束后由 Drop 清理，异常路径也能删干净。
struct TempConfig(std::path::PathBuf);

impl Drop for TempConfig {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// 拉一次 `/api/live` 直到 EOF 或出错；返回错误文本供退避分类使用。
fn run_stream_once(
    app: &AppHandle,
    host: &str,
    port: u16,
    stream: &str,
    stop: &AtomicBool,
    child_slot: &Arc<Mutex<Option<Child>>>,
) -> Result<(), String> {
    let (mut command, config_path) = crate::real_device::live_curl_command(host, port, stream)?;
    let _config_guard = TempConfig(config_path);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("启动拉流进程失败：{error}"))?;
    let mut stdout = child.stdout.take().ok_or("拉流进程没有 stdout")?;
    let stderr = child.stderr.take();
    let stderr_handle = stderr.map(|mut pipe| {
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = pipe.by_ref().take(4096).read_to_end(&mut buffer);
            String::from_utf8_lossy(&buffer).trim().to_string()
        })
    });
    *child_slot.lock().map_err(|_| "拉流会话锁损坏")? = Some(child);

    let mut parser = MjpegBoundaryParser::new(REAL_DEVICE_BOUNDARY);
    let mut buffer = [0u8; 8192];
    let mut last_emit: Option<Instant> = None;
    let mut read_error: Option<String> = None;
    loop {
        if stop.load(Ordering::SeqCst) {
            kill_child(child_slot);
            return Ok(());
        }
        match stdout.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                for jpeg in parser.push(&buffer[..read]) {
                    let now = Instant::now();
                    if !should_emit(last_emit, now) {
                        continue;
                    }
                    if last_emit.is_none() {
                        // 首帧到达才把状态从 connecting 推到 streaming：
                        // 只连上 TCP 不算成功，画面能不能出来以第一帧为准。
                        emit_state(app, host, port, "streaming", "MJPEG 拉流中", 0, 0);
                    }
                    last_emit = Some(now);
                    let _ = app.emit(
                        FRAME_EVENT,
                        FramePayload {
                            host: host.to_string(),
                            port,
                            stream: stream.to_string(),
                            byte_length: jpeg.len(),
                            jpeg_base64: base64::engine::general_purpose::STANDARD.encode(&jpeg),
                            captured_at: chrono::Utc::now().to_rfc3339(),
                        },
                    );
                }
            }
            Err(error) => {
                read_error = Some(format!("读取拉流数据失败：{error}"));
                break;
            }
        }
    }

    let status = child_slot
        .lock()
        .ok()
        .and_then(|mut guard| guard.take())
        .and_then(|mut child| child.wait().ok());
    let stderr_text = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    if stop.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(error) = read_error {
        return Err(error);
    }
    match status {
        Some(status) if status.success() => Ok(()),
        Some(status) => Err(format!(
            "拉流进程退出（{status}）：{}",
            if stderr_text.is_empty() {
                "无 stderr 输出".to_string()
            } else {
                stderr_text
            }
        )),
        // 子进程被 stop 取走并 kill 时状态为空，按正常结束处理。
        None => Ok(()),
    }
}

fn run_stream_loop(
    app: AppHandle,
    registry: StreamRegistry,
    session_id: u64,
    host: String,
    port: u16,
    stream: String,
    stop: Arc<AtomicBool>,
    child_slot: Arc<Mutex<Option<Child>>>,
) {
    let mut attempt = 0u32;
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        emit_state(&app, &host, port, "connecting", "正在建立 MJPEG 连接", 0, attempt);
        match run_stream_once(&app, &host, port, &stream, &stop, &child_slot) {
            Ok(()) => {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                // 设备端 idle 会主动断流；重连太勤会在设备侧留下大量 CLOSE_WAIT，
                // 2 秒间隔既能快速恢复，也不会把对端线程池打满。
                attempt = 0;
                emit_state(&app, &host, port, "reconnecting", "流已结束，2 秒后重连", 2000, attempt);
                sleep_interruptible(Duration::from_millis(2000), &stop);
            }
            Err(message) => {
                let kind = classify_disconnect(&message);
                let decision = next_backoff(attempt, kind);
                let state = if decision.give_up { "failed" } else { "reconnecting" };
                emit_state(&app, &host, port, state, &format!("{message}｜{}", decision.reason), decision.delay_ms, attempt);
                if decision.give_up {
                    break;
                }
                sleep_interruptible(Duration::from_millis(decision.delay_ms), &stop);
                attempt = attempt.saturating_add(1);
            }
        }
    }
    emit_state(&app, &host, port, "stopped", "拉流已停止", 0, attempt);
    let key = stream_key(&host, port);
    if let Ok(mut sessions) = registry.sessions.lock() {
        if sessions.get(&key).map(|session| session.id) == Some(session_id) {
            sessions.remove(&key);
        }
    }
}

#[tauri::command]
pub fn real_device_stream_start(
    app: AppHandle,
    registry: State<'_, StreamRegistry>,
    host: String,
    port: u16,
    stream: String,
) -> Result<(), String> {
    validate_stream(&stream)?;
    let key = stream_key(&host, port);
    let mut sessions = registry.sessions.lock().map_err(|_| "拉流注册表锁损坏")?;
    if sessions.contains_key(&key) {
        return Ok(());
    }
    let stop = Arc::new(AtomicBool::new(false));
    let child_slot = Arc::new(Mutex::new(None));
    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::SeqCst);
    sessions.insert(
        key,
        StreamSession {
            id: session_id,
            stop: stop.clone(),
            child: child_slot.clone(),
        },
    );
    drop(sessions);
    let registry_clone = registry.inner().clone();
    thread::spawn(move || {
        run_stream_loop(app, registry_clone, session_id, host, port, stream, stop, child_slot)
    });
    Ok(())
}

#[tauri::command]
pub fn real_device_stream_stop(
    registry: State<'_, StreamRegistry>,
    host: String,
    port: u16,
) -> Result<(), String> {
    let key = stream_key(&host, port);
    let session = registry
        .sessions
        .lock()
        .map_err(|_| "拉流注册表锁损坏")?
        .remove(&key);
    if let Some(session) = session {
        session.stop.store(true, Ordering::SeqCst);
        if let Some(mut child) = session.child.lock().ok().and_then(|mut guard| guard.take()) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    Ok(())
}

#[tauri::command]
pub fn real_device_stream_active(
    registry: State<'_, StreamRegistry>,
    host: String,
    port: u16,
) -> Result<bool, String> {
    Ok(registry
        .sessions
        .lock()
        .map_err(|_| "拉流注册表锁损坏")?
        .contains_key(&stream_key(&host, port)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_https_main_and_sub_endpoints() {
        let main = build_mjpeg_endpoint("192.168.1.20", 8443, "main").unwrap();
        assert_eq!(main.url, "https://192.168.1.20:8443/api/live?quality=main");
        assert_eq!(main.transport, "HTTPS");
        assert_eq!(main.content_type, "multipart/x-mixed-replace; boundary=quietsentry-frame");
        let sub = build_mjpeg_endpoint("front-door.local", 9443, "sub").unwrap();
        assert_eq!(sub.url, "https://front-door.local:9443/api/live?quality=sub");
        assert!(sub.content_type.contains("x-mixed-replace"));
        let auto = build_mjpeg_endpoint("192.168.1.20", 8443, "auto").unwrap();
        assert_eq!(auto.url, "https://192.168.1.20:8443/api/live?quality=auto");
    }

    /// F-03 回归：不得再生成设备端不存在的 `/api/stream/*.mjpeg`，边界不得再写成 `--qs-frame`
    #[test]
    fn endpoint_never_uses_dead_stream_route_or_double_dash_boundary() {
        for stream in ["main", "sub", "auto"] {
            let endpoint = build_mjpeg_endpoint("192.168.1.20", 8443, stream).unwrap();
            assert!(!endpoint.url.contains("/api/stream/"));
            assert!(endpoint.url.starts_with("https://192.168.1.20:8443/api/live?quality="));
            assert!(!endpoint.content_type.contains("qs-frame"));
            assert!(endpoint.content_type.ends_with("boundary=quietsentry-frame"));
        }
    }

    #[test]
    fn rejects_http_only_bad_host_and_unknown_stream() {
        assert!(build_mjpeg_endpoint("192.168.1.20", 8080, "main").is_err());
        assert!(build_mjpeg_endpoint("192.168.1.20", 80, "sub").is_err());
        assert!(build_mjpeg_endpoint("https://192.168.1.20", 8443, "main").is_err());
        assert!(build_mjpeg_endpoint("192.168.1.20/path", 8443, "main").is_err());
        assert!(build_mjpeg_endpoint("192.168.1.20", 8443, "third").is_err());
        assert!(build_mjpeg_endpoint("", 8443, "main").is_err());
    }

    #[test]
    fn parses_two_jpeg_frames_across_chunk_boundaries() {
        let mut parser = MjpegBoundaryParser::new(REAL_DEVICE_BOUNDARY);
        let frame1 = [0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9];
        let frame2 = [0xFF, 0xD8, 9, 8, 0xFF, 0xD9];
        let mut bytes = Vec::new();
        for frame in [&frame1[..], &frame2[..]] {
            bytes.extend_from_slice(b"--quietsentry-frame\r\nContent-Type: image/jpeg\r\n\r\n");
            bytes.extend_from_slice(frame);
            bytes.extend_from_slice(b"\r\n");
        }
        bytes.extend_from_slice(b"--quietsentry-frame\r\n");
        let mut collected = Vec::new();
        for chunk in bytes.chunks(7) {
            collected.extend(parser.push(chunk));
        }
        assert_eq!(collected.len(), 2);
        assert_eq!(collected[0], frame1);
        assert_eq!(collected[1], frame2);
    }

    #[test]
    fn ignores_parts_without_jpeg_markers() {
        let mut parser = MjpegBoundaryParser::new(REAL_DEVICE_BOUNDARY);
        let bytes = b"--quietsentry-frame\r\nContent-Type: text/plain\r\n\r\nno image\r\n--quietsentry-frame\r\n";
        assert!(parser.push(bytes).is_empty());
    }

    #[test]
    fn only_main_and_sub_streams_are_allowed() {
        assert!(validate_stream("main").is_ok());
        assert!(validate_stream("sub").is_ok());
        assert!(validate_stream("auto").is_ok());
        assert!(validate_stream("third").is_err());
        assert!(validate_stream("").is_err());
    }

    #[test]
    fn frame_throttle_keeps_first_frame_and_caps_rate() {
        let start = Instant::now();
        assert!(should_emit(None, start));
        assert!(!should_emit(Some(start), start + Duration::from_millis(79)));
        assert!(should_emit(Some(start), start + FRAME_EMIT_INTERVAL));
        assert!(should_emit(Some(start), start + Duration::from_millis(500)));
    }

    #[test]
    fn stream_key_is_host_and_port() {
        assert_eq!(stream_key("127.0.0.1", 18444), "127.0.0.1:18444");
    }

    /// 真机边界值取自 Android `DeviceServer.BOUNDARY`；写错时这里会先红，
    /// 不必等真机联调才发现「已连接但永远没有帧」。
    #[test]
    fn parses_device_boundary_headers_across_chunks() {
        assert_eq!(REAL_DEVICE_BOUNDARY, "quietsentry-frame");
        let mut parser = MjpegBoundaryParser::new(REAL_DEVICE_BOUNDARY);
        let body: &[u8] = b"--quietsentry-frame\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\nX-Timestamp: 1700000000000\r\n\r\n\xff\xd8\x01\x02\xff\xd9\r\n--quietsentry-frame\r\n";
        assert!(parser.push(&body[..30]).is_empty());
        let frames = parser.push(&body[30..]);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], vec![0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    }
}
