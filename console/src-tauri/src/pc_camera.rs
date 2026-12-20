//! 本机 PC 摄像头原生采集（PRD v1.2 §4.2 / §7 PCM-FR-18 / NFR-PCM-09）。
//!
//! 使用 Windows Media Foundation（经 nokhwa）枚举/打开内置或 USB UVC 摄像头，
//! 输出 640x480 JPEG；本机预览通过 Tauri 事件直推，不经过 HTTP 回环。

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::monitor::{CAM_PREVIEW_FPS, CAM_ZOOM_MAX, CAM_ZOOM_MIN};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraDeviceInfo {
    pub id: String,
    pub index: u32,
    pub name: String,
    pub lens: String,
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraError {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcCameraStatus {
    pub enabled: bool,
    pub running: bool,
    pub paused: bool,
    pub masked: bool,
    pub mirror: bool,
    pub zoom: f32,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub width: u32,
    pub height: u32,
    pub target_fps: u32,
    pub actual_fps: f32,
    pub bitrate_kbps: u32,
    pub power_source: String,
    pub frame_seq: u64,
    pub last_frame_at: Option<u64>,
    pub last_error: Option<CameraError>,
    pub lens: String,
    pub audio: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraFrame {
    pub jpeg_base64: String,
    pub byte_length: usize,
    pub width: u32,
    pub height: u32,
    pub captured_at: u64,
    pub masked: bool,
    pub seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewEvent {
    jpeg_base64: String,
    width: u32,
    height: u32,
    captured_at: u64,
    fps: f32,
    bitrate_kbps: u32,
    masked: bool,
    seq: u64,
}

struct CameraState {
    enabled: bool,
    running: bool,
    paused: bool,
    masked: bool,
    mirror: bool,
    zoom: f32,
    device_index: u32,
    device_id: Option<String>,
    device_name: Option<String>,
    width: u32,
    height: u32,
    target_fps: u32,
    actual_fps: f32,
    bitrate_kbps: u32,
    power_source: String,
    frame_seq: u64,
    last_frame_at: Option<u64>,
    last_frame_jpeg: Option<Vec<u8>>,
    last_frame_sub_jpeg: Option<Vec<u8>>,
    last_error: Option<CameraError>,
    lens: String,
}

impl Default for CameraState {
    fn default() -> Self {
        Self {
            enabled: false,
            running: false,
            paused: false,
            masked: false,
            mirror: false,
            zoom: CAM_ZOOM_MIN,
            device_index: 0,
            device_id: None,
            device_name: None,
            width: 640,
            height: 480,
            target_fps: CAM_PREVIEW_FPS,
            actual_fps: 0.0,
            bitrate_kbps: 0,
            power_source: "bus".into(),
            frame_seq: 0,
            last_frame_at: None,
            last_frame_jpeg: None,
            last_frame_sub_jpeg: None,
            last_error: None,
            lens: "front".into(),
        }
    }
}

impl CameraState {
    fn status(&self) -> PcCameraStatus {
        PcCameraStatus {
            enabled: self.enabled,
            running: self.running,
            paused: self.paused,
            masked: self.masked,
            mirror: self.mirror,
            zoom: self.zoom,
            device_id: self.device_id.clone(),
            device_name: self.device_name.clone(),
            width: self.width,
            height: self.height,
            target_fps: self.target_fps,
            actual_fps: self.actual_fps,
            bitrate_kbps: self.bitrate_kbps,
            power_source: self.power_source.clone(),
            frame_seq: self.frame_seq,
            last_frame_at: self.last_frame_at,
            last_error: self.last_error.clone(),
            lens: self.lens.clone(),
            audio: false,
        }
    }
}

pub struct PcCameraManager {
    state: Arc<Mutex<CameraState>>,
    stop: Arc<AtomicBool>,
    /// 存活的管理器句柄数（含克隆体）。仅当最后一个句柄释放时才停止采集线程，
    /// 避免节点服务连接线程等短命克隆退出时误停采集（2026-12-20 实测发现）。
    handles: Arc<AtomicUsize>,
    app: Option<AppHandle>,
}

impl Clone for PcCameraManager {
    fn clone(&self) -> Self {
        self.handles.fetch_add(1, Ordering::Relaxed);
        Self {
            state: self.state.clone(),
            stop: self.stop.clone(),
            handles: self.handles.clone(),
            app: self.app.clone(),
        }
    }
}

impl Default for PcCameraManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PcCameraManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(CameraState::default())),
            stop: Arc::new(AtomicBool::new(false)),
            handles: Arc::new(AtomicUsize::new(1)),
            app: None,
        }
    }

    pub fn with_app(app: AppHandle) -> Self {
        Self {
            state: Arc::new(Mutex::new(CameraState::default())),
            stop: Arc::new(AtomicBool::new(false)),
            handles: Arc::new(AtomicUsize::new(1)),
            app: Some(app),
        }
    }

    
    pub fn status(&self) -> PcCameraStatus {
        self.state.lock().map(|s| s.status()).unwrap_or_else(|_| CameraState::default().status())
    }

    pub fn list_devices(&self) -> Vec<CameraDeviceInfo> {
        #[cfg(target_os = "windows")]
        {
            use nokhwa::query;
            use nokhwa::utils::ApiBackend;
            match query(ApiBackend::Auto) {
                Ok(list) => list
                    .into_iter()
                    .enumerate()
                    .map(|(index, info)| CameraDeviceInfo {
                        id: format!("cam-{index}"),
                        index: index as u32,
                        name: if info.human_name().trim().is_empty() {
                            format!("PC 摄像头 {}", index + 1)
                        } else {
                            info.human_name()
                        },
                        lens: "front".into(),
                        available: true,
                    })
                    .collect(),
                Err(error) => {
                    if let Ok(mut state) = self.state.lock() {
                        state.last_error = Some(CameraError {
                            code: "E_CAM_NOT_FOUND".into(),
                            message: format!("未检测到可用摄像头：{error}"),
                        });
                    }
                    Vec::new()
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            Vec::new()
        }
    }

    /// 预热摄像头句柄（只建 MF 会话、不 open_stream、不取帧，指示灯不亮），
    /// 把首次启用时 `Camera::new` 的 0.7–1.8s 成本提前到页面打开阶段。
    pub fn prewarm(&self, device_index: Option<u32>) {
        #[cfg(target_os = "windows")]
        {
            let index = device_index.unwrap_or(0);
            let _ = std::thread::Builder::new()
                .name("quietsentry-pc-camera-warm".into())
                .spawn(move || {
                    let _ = camera_pool::prewarm(index);
                });
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = device_index;
        }
    }

    pub fn enable(&self, device_index: Option<u32>) -> Result<PcCameraStatus, String> {
        self.disable();
        let index = device_index.unwrap_or(0);
        let devices = self.list_devices();
        let Some(device) = devices.iter().find(|item| item.index == index).cloned() else {
            let error = CameraError {
                code: "E_CAM_NOT_FOUND".into(),
                message: "未检测到摄像头，请检查系统权限或连接 USB 摄像头".into(),
            };
            if let Ok(mut state) = self.state.lock() {
                state.enabled = false;
                state.running = false;
                state.last_error = Some(error);
            }
            return Err("E_CAM_NOT_FOUND：未检测到可用摄像头".into());
        };

        {
            let mut state = self.state.lock().map_err(|_| "摄像头状态锁失败")?;
            state.enabled = true;
            state.running = true;
            state.paused = false;
            state.device_index = index;
            state.device_id = Some(device.id.clone());
            state.device_name = Some(device.name.clone());
            state.last_error = None;
            state.width = 640;
            state.height = 480;
            state.target_fps = CAM_PREVIEW_FPS;
        }
        self.stop.store(false, Ordering::Relaxed);
        let state = self.state.clone();
        let stop = self.stop.clone();
        let app = self.app.clone();
        std::thread::Builder::new()
            .name("quietsentry-pc-camera".into())
            .spawn(move || capture_loop(index, state, stop, app))
            .map_err(|error| format!("启动摄像头采集线程失败：{error}"))?;
        Ok(self.status())
    }

    pub fn disable(&self) -> PcCameraStatus {
        self.stop.store(true, Ordering::Relaxed);
        // 等待采集线程在 1s 内退出；线程会释放 Camera 句柄。
        let deadline = std::time::Instant::now() + Duration::from_millis(900);
        while std::time::Instant::now() < deadline {
            if let Ok(mut state) = self.state.lock() {
                if !state.running {
                    state.enabled = false;
                    state.actual_fps = 0.0;
                    state.bitrate_kbps = 0;
                    return state.status();
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Ok(mut state) = self.state.lock() {
            state.enabled = false;
            state.running = false;
            state.actual_fps = 0.0;
            state.bitrate_kbps = 0;
            state.status()
        } else {
            CameraState::default().status()
        }
    }

    pub fn set_paused(&self, paused: bool) -> PcCameraStatus {
        if let Ok(mut state) = self.state.lock() {
            state.paused = paused;
        }
        self.status()
    }

    pub fn set_masked(&self, masked: bool) -> PcCameraStatus {
        if let Ok(mut state) = self.state.lock() {
            state.masked = masked;
        }
        self.status()
    }

    pub fn set_mirror(&self, mirror: bool) -> PcCameraStatus {
        if let Ok(mut state) = self.state.lock() {
            state.mirror = mirror;
        }
        self.status()
    }

    pub fn set_zoom(&self, zoom: f32) -> Result<PcCameraStatus, String> {
        if !zoom.is_finite() || !(CAM_ZOOM_MIN..=CAM_ZOOM_MAX).contains(&zoom) {
            return Err("E_CAM_ZOOM_OUT_OF_RANGE：变焦范围 1.0–4.0".into());
        }
        if let Ok(mut state) = self.state.lock() {
            state.zoom = zoom;
        }
        Ok(self.status())
    }

    pub fn snapshot(&self) -> Result<CameraFrame, String> {
        let state = self.state.lock().map_err(|_| "摄像头状态锁失败")?;
        let Some(jpeg) = state.last_frame_jpeg.clone() else {
            return Err("E_CAM_NO_FRAME：尚未采集到画面".into());
        };
        Ok(CameraFrame {
            jpeg_base64: STANDARD.encode(&jpeg),
            byte_length: jpeg.len(),
            width: state.width,
            height: state.height,
            captured_at: state.last_frame_at.unwrap_or_else(now_ms),
            masked: state.masked,
            seq: state.frame_seq,
        })
    }

    /// 供节点服务 `/api/live` 与 `/api/snapshot` 使用的原始 JPEG。
    #[allow(dead_code)]
    pub fn latest_jpeg(&self) -> Option<(Vec<u8>, bool, u64)> {
        let state = self.state.lock().ok()?;
        let jpeg = state.last_frame_jpeg.clone()?;
        Some((jpeg, state.masked, state.last_frame_at.unwrap_or_else(now_ms)))
    }

    #[allow(dead_code)]
    pub fn latest_jpeg_for_server(&self) -> Option<Vec<u8>> {
        self.latest_jpeg().map(|(jpeg, _masked, _at)| jpeg)
    }

    /// 测试注入帧：不依赖物理摄像头即可验证节点 API/流式契约。
    #[cfg(test)]
    pub fn inject_test_frame(&self, jpeg: Vec<u8>, masked: bool) {
        if let Ok(mut state) = self.state.lock() {
            state.enabled = true;
            state.running = true;
            state.masked = masked;
            state.width = 640;
            state.height = 480;
            state.frame_seq = state.frame_seq.saturating_add(1);
            state.last_frame_at = Some(now_ms());
            state.bitrate_kbps = (jpeg.len() as u32 * 8 / 1000).min(99_999);
            state.last_frame_jpeg = Some(jpeg);
            state.last_frame_sub_jpeg = Some(make_black_jpeg(320, 240).unwrap_or_default());
            state.last_error = None;
        }
    }

    /// 供节点服务 `/api/live`、`/api/snapshot` 使用：同时返回 seq 以便发送端去重限频。
    /// quality=sub 使用同一采集帧缩放出的子码流（320x240），不重复打开相机。
    pub fn latest_frame_for_quality(&self, quality: &str) -> Option<(Vec<u8>, bool, u64, u64)> {
        let state = self.state.lock().ok()?;
        let jpeg = if quality == "sub" {
            state.last_frame_sub_jpeg.clone().or_else(|| state.last_frame_jpeg.clone())?
        } else {
            state.last_frame_jpeg.clone()?
        };
        Some((
            jpeg,
            state.masked,
            state.last_frame_at.unwrap_or_else(now_ms),
            state.frame_seq,
        ))
    }
}

impl Drop for PcCameraManager {
    fn drop(&mut self) {
        // 只有最后一个管理器句柄释放时才通知采集线程退出；
        // 克隆体的生命周期短于采集线程（如每次节点 API 请求的连接线程），不得误停采集。
        if self.handles.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.stop.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(target_os = "windows")]
mod camera_pool {
    //! 进程级摄像头句柄池。
    //!
    //! 目的：
    //! 1. 预热——Media Foundation 首次 `Camera::new` 在本机实测 0.7–1.8s，
    //!    把它提前到页面打开/应用启动，授权后首帧只剩 open_stream + 首帧（约 0.9s）。
    //! 2. 复用——停流不销毁句柄，二次启用在 20ms 级别恢复。
    //! 3. 规避 nokhwa 0.10 在 Windows 直接 drop Camera 触发的访问冲突（实测 0xC0000005），
    //!    句柄统一停流后交进程回收，不在热路径 drop。

    use std::sync::Mutex;
    use std::time::Instant;

    use nokhwa::Camera;

    /// nokhwa 0.10 的 `Camera` 内含 `Box<dyn CaptureBackendTrait>` 未标 `Send`。
    /// 这里用包装类型声明可跨线程：`Camera` 只会在持有 SLOT 互斥锁时被放入/取出，
    /// 且任一时刻仅一个线程持有并访问它（采集线程或预热线程），不并发使用。
    struct SendCamera(Camera);
    // SAFETY: 见上，独占访问由 SLOT 的 Mutex 与「取出后独占」语义保证。
    unsafe impl Send for SendCamera {}

    static SLOT: Mutex<Option<(u32, SendCamera)>> = Mutex::new(None);

    fn lock() -> Result<std::sync::MutexGuard<'static, Option<(u32, SendCamera)>>, String> {
        SLOT.lock().map_err(|_| "E_CAM_UNAVAILABLE：摄像头句柄池锁失败".to_string())
    }

    /// 仅创建 MF 会话与格式协商，不 open_stream、不取帧（指示灯不亮）。
    /// 返回新建耗时（毫秒）；已预热则返回 0。
    pub fn prewarm(index: u32) -> Result<u64, String> {
        let mut slot = lock()?;
        if matches!(slot.as_ref(), Some((cached, _)) if *cached == index) {
            return Ok(0);
        }
        if let Some((_, SendCamera(mut stale))) = slot.take() {
            let _ = stale.stop_stream();
            std::mem::forget(stale);
        }
        let started = Instant::now();
        let camera = super::create_camera(index)?;
        *slot = Some((index, SendCamera(camera)));
        Ok(started.elapsed().as_millis() as u64)
    }

    pub fn acquire(index: u32) -> Result<Camera, String> {
        let mut slot = lock()?;
        let mut camera = match slot.take() {
            Some((cached, SendCamera(camera))) if cached == index => camera,
            Some((_, SendCamera(mut stale))) => {
                let _ = stale.stop_stream();
                std::mem::forget(stale);
                super::create_camera(index)?
            }
            None => super::create_camera(index)?,
        };
        match camera.open_stream() {
            Ok(_) => Ok(camera),
            Err(error) => {
                let message = super::map_open_error(&error.to_string());
                std::mem::forget(camera);
                Err(message)
            }
        }
    }

    /// 停流并归还句柄；池已占用时放弃句柄（不 drop，避免崩溃）。
    pub fn release(index: u32, mut camera: Camera) {
        let _ = camera.stop_stream();
        if let Ok(mut slot) = SLOT.lock() {
            if slot.is_none() {
                *slot = Some((index, SendCamera(camera)));
                return;
            }
        }
        std::mem::forget(camera);
    }
}

#[cfg(target_os = "windows")]
fn create_camera(index: u32) -> Result<nokhwa::Camera, String> {
    use nokhwa::pixel_format::RgbFormat;
    use nokhwa::utils::{
        CameraFormat, CameraIndex, FrameFormat, RequestedFormat, RequestedFormatType, Resolution,
    };
    use nokhwa::Camera;

    let index = CameraIndex::Index(index);
    // Closest 让驱动在 640x480 档位里自选帧率（本机 HP HD Camera 实测出 30fps），
    // 预览节流由 CAM_PREVIEW_FPS 控制，不写死 10fps 以免被降到 10fps 档。
    let preferred = CameraFormat::new(Resolution::new(640, 480), FrameFormat::YUYV, 30);
    let requested = RequestedFormat::new::<RgbFormat>(RequestedFormatType::Closest(preferred));
    Camera::new(index, requested).map_err(|error| map_open_error(&error.to_string()))
}

#[cfg(not(target_os = "windows"))]
fn create_camera(_index: u32) -> Result<(), String> {
    Err("E_CAM_UNAVAILABLE：当前平台暂不支持 PC 摄像头采集".into())
}

#[cfg(target_os = "windows")]
fn open_camera(index: u32) -> Result<nokhwa::Camera, String> {
    camera_pool::acquire(index)
}

#[cfg(not(target_os = "windows"))]
fn open_camera(_index: u32) -> Result<(), String> {
    Err("E_CAM_UNAVAILABLE：当前平台暂不支持 PC 摄像头采集".into())
}

fn map_open_error(message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("permission") || lower.contains("access") || lower.contains("拒绝") || lower.contains("denied") {
        format!("E_CAM_PERMISSION：相机权限被拒绝或无访问权限（{message}）")
    } else if lower.contains("busy") || lower.contains("in use") || lower.contains("占用") {
        format!("E_CAM_BUSY：摄像头正被其他程序占用（{message}）")
    } else if lower.contains("not found") || lower.contains("no device") || lower.contains("不存在") {
        format!("E_CAM_NOT_FOUND：未找到可用摄像头（{message}）")
    } else if lower.contains("disconnect") || lower.contains("removed") {
        format!("E_CAM_UNPLUGGED：摄像头已断开（{message}）")
    } else {
        format!("E_CAM_UNAVAILABLE：打开摄像头失败（{message}）")
    }
}

fn error_code_of(error: &str) -> &'static str {
    if error.starts_with("E_CAM_PERMISSION") {
        "E_CAM_PERMISSION"
    } else if error.starts_with("E_CAM_BUSY") {
        "E_CAM_BUSY"
    } else if error.starts_with("E_CAM_UNPLUGGED") {
        "E_CAM_UNPLUGGED"
    } else if error.starts_with("E_CAM_NOT_FOUND") {
        "E_CAM_NOT_FOUND"
    } else if error.starts_with("E_CAM_ZOOM_OUT_OF_RANGE") {
        "E_CAM_ZOOM_OUT_OF_RANGE"
    } else if error.starts_with("E_CAM_NO_FRAME") {
        "E_CAM_NO_FRAME"
    } else {
        "E_CAM_UNAVAILABLE"
    }
}

#[cfg(target_os = "windows")]
fn capture_loop(
    index: u32,
    state: Arc<Mutex<CameraState>>,
    stop: Arc<AtomicBool>,
    app: Option<AppHandle>,
) {
    use nokhwa::pixel_format::RgbFormat;

    let mut restart_attempts = 0;
    'session: while !stop.load(Ordering::Relaxed) {
        let mut camera = match open_camera(index) {
            Ok(camera) => {
                restart_attempts = 0;
                camera
            }
            Err(error) => {
                if let Ok(mut guard) = state.lock() {
                    guard.last_error = Some(CameraError {
                        code: error_code_of(&error).into(),
                        message: error.clone(),
                    });
                    guard.running = false;
                    guard.enabled = false;
                }
                return;
            }
        };
        let mut last_frame_tick = std::time::Instant::now();
        let mut frame_times: Vec<std::time::Instant> = Vec::new();
        let mut consecutive_errors = 0u32;
        let mut fatal = false;
        while !stop.load(Ordering::Relaxed) {
            // 暂停（远程 Owner 或本机）：停止取帧采集，保留相机句柄与节点监听；恢复由本机确认。
            let paused_now = state.lock().map(|guard| guard.paused).unwrap_or(false);
            if paused_now {
                if let Ok(mut guard) = state.lock() {
                    guard.actual_fps = 0.0;
                    guard.bitrate_kbps = 0;
                }
                std::thread::sleep(Duration::from_millis(80));
                last_frame_tick = std::time::Instant::now();
                continue;
            }
            let frame_result = camera.frame().and_then(|buffer| {
                buffer
                    .decode_image::<RgbFormat>()
                    .map_err(|error| nokhwa::NokhwaError::ProcessFrameError {
                        src: buffer.source_frame_format(),
                        destination: "rgb".into(),
                        error: error.to_string(),
                    })
            });
            match frame_result {
                Ok(rgb) => {
                    consecutive_errors = 0;
                    let (width, height) = (rgb.width(), rgb.height());
                    let (masked, mirror, zoom) = match state.lock() {
                        Ok(guard) => (guard.masked, guard.mirror, guard.zoom),
                        Err(_) => break,
                    };
                    let (sub_w, sub_h) = (width / 2, height / 2);
                    let (jpeg, sub_jpeg) = if masked {
                        // 隐私遮罩：继续采集但输出整幅黑帧，主流/子流都涂黑。
                        (
                            make_black_jpeg(width, height).unwrap_or_default(),
                            make_black_jpeg(sub_w.max(1), sub_h.max(1)).unwrap_or_default(),
                        )
                    } else {
                        // 默认（无镜像、1.0 变焦）直接借用解码缓冲编码，避免每帧 ~0.9MB 的大块克隆/拷贝，
                        // 降低长期运行时的堆碎片与工作集增长（T09163 soak 内存观测）。
                        let raw = rgb.as_raw();
                        let transformed_owned: Vec<u8>;
                        let transformed: &[u8] =
                            if (zoom - 1.0).abs() < f32::EPSILON && !mirror {
                                raw.as_slice()
                            } else {
                                transformed_owned = apply_mirror_zoom(raw, width, height, mirror, zoom);
                                transformed_owned.as_slice()
                            };
                        let sub = resize_rgb(transformed, width, height, sub_w.max(1), sub_h.max(1));
                        (
                            encode_jpeg(transformed, width, height).unwrap_or_default(),
                            encode_jpeg(&sub, sub_w.max(1), sub_h.max(1)).unwrap_or_default(),
                        )
                    };
                    let now = now_ms();
                    frame_times.push(std::time::Instant::now());
                    frame_times.retain(|t| now_duration_since(*t) < Duration::from_secs(2));
                    let fps = if frame_times.len() >= 2 {
                        let elapsed = frame_times.last().unwrap().duration_since(frame_times[0]).as_secs_f32();
                        if elapsed > 0.0 { (frame_times.len() - 1) as f32 / elapsed } else { 0.0 }
                    } else { 0.0 };
                    let kbps = (jpeg.len() as u32 * 8 / 1000).min(99_999);
                    let seq;
                    {
                        let Ok(mut guard) = state.lock() else { break };
                        guard.running = true;
                        guard.enabled = true;
                        guard.width = width;
                        guard.height = height;
                        guard.actual_fps = (fps * 10.0).round() / 10.0;
                        guard.target_fps = CAM_PREVIEW_FPS;
                        guard.bitrate_kbps = kbps;
                        guard.frame_seq = guard.frame_seq.saturating_add(1);
                        seq = guard.frame_seq;
                        guard.last_frame_at = Some(now);
                        guard.last_frame_jpeg = Some(jpeg.clone());
                        guard.last_frame_sub_jpeg = Some(sub_jpeg);
                        guard.last_error = None;
                    }
                    if let Some(app) = &app {
                        let _ = app.emit(
                            "camera://preview",
                            PreviewEvent {
                                jpeg_base64: STANDARD.encode(&jpeg),
                                width,
                                height,
                                captured_at: now,
                                fps: (fps * 10.0).round() / 10.0,
                                bitrate_kbps: kbps,
                                masked,
                                seq,
                            },
                        );
                    }
                    // 截止时刻累加节拍（固定 15Hz，不随编码耗时漂移），保证稳态帧率贴合 CAM_PREVIEW_FPS。
                    let min_interval = Duration::from_millis(1000 / CAM_PREVIEW_FPS.max(1) as u64);
                    last_frame_tick += min_interval;
                    let now_tick = std::time::Instant::now();
                    if last_frame_tick > now_tick {
                        std::thread::sleep(last_frame_tick - now_tick);
                    } else {
                        // 落后超过一个周期（如系统卡顿）则重置节拍，不补帧堆积。
                        last_frame_tick = std::time::Instant::now();
                    }
                }
                Err(error) => {
                    consecutive_errors += 1;
                    let message = error.to_string();
                    if let Ok(mut guard) = state.lock() {
                        guard.last_error = Some(CameraError {
                            code: error_code_of(&message).into(),
                            message: message.clone(),
                        });
                    }
                    if consecutive_errors >= 3 {
                        restart_attempts += 1;
                        if restart_attempts > 2 {
                            if let Ok(mut guard) = state.lock() {
                                guard.running = false;
                                guard.enabled = false;
                                guard.last_error = Some(CameraError {
                                    code: "E_CAM_DEVICE_LOST".into(),
                                    message: format!("摄像头连续取帧失败，已停止采集：{message}"),
                                });
                            }
                            fatal = true;
                            break;
                        }
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
        }
        // 归还句柄（仅停流，不销毁）：二次启用秒开，且规避 nokhwa drop 崩溃。
        camera_pool::release(index, camera);
        if fatal {
            break 'session;
        }
    }
    if let Ok(mut guard) = state.lock() {
        guard.running = false;
        guard.actual_fps = 0.0;
        guard.bitrate_kbps = 0;
    }
}

#[cfg(not(target_os = "windows"))]
fn capture_loop(
    _index: u32,
    state: Arc<Mutex<CameraState>>,
    _stop: Arc<AtomicBool>,
    _app: Option<AppHandle>,
) {
    if let Ok(mut guard) = state.lock() {
        guard.running = false;
        guard.enabled = false;
        guard.last_error = Some(CameraError {
            code: "E_CAM_UNAVAILABLE".into(),
            message: "当前平台暂不支持 PC 摄像头采集".into(),
        });
    }
}

fn now_duration_since(t: std::time::Instant) -> Duration {
    t.elapsed()
}

/// 数字变焦（中心裁切后缩放回目标尺寸）+ 水平镜像。
pub fn apply_mirror_zoom(src: &[u8], width: u32, height: u32, mirror: bool, zoom: f32) -> Vec<u8> {
    let w = width.max(1) as usize;
    let h = height.max(1) as usize;
    if src.len() < w * h * 3 {
        return vec![0; w * h * 3];
    }
    let zoom = zoom.clamp(CAM_ZOOM_MIN, CAM_ZOOM_MAX);
    if (zoom - 1.0).abs() < f32::EPSILON && !mirror {
        return src.to_vec();
    }
    let crop_w = (w as f32 / zoom).round().max(1.0) as usize;
    let crop_h = (h as f32 / zoom).round().max(1.0) as usize;
    let x0 = (w.saturating_sub(crop_w)) / 2;
    let y0 = (h.saturating_sub(crop_h)) / 2;
    let mut out = vec![0u8; w * h * 3];
    for y in 0..h {
        let sy = y0 + (y * crop_h / h).min(crop_h.saturating_sub(1));
        for x in 0..w {
            let dx = if mirror { w - 1 - x } else { x };
            let sx = x0 + (x * crop_w / w).min(crop_w.saturating_sub(1));
            let src_idx = (sy * w + sx) * 3;
            let dst_idx = (y * w + dx) * 3;
            if src_idx + 2 < src.len() && dst_idx + 2 < out.len() {
                out[dst_idx..dst_idx + 3].copy_from_slice(&src[src_idx..src_idx + 3]);
            }
        }
    }
    out
}

/// 最近邻缩放：子码流从同一主码流采样帧缩放，不重复打开摄像头。
pub fn resize_rgb(src: &[u8], src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> Vec<u8> {
    let sw = src_w.max(1) as usize;
    let sh = src_h.max(1) as usize;
    let dw = dst_w.max(1) as usize;
    let dh = dst_h.max(1) as usize;
    if src.len() < sw * sh * 3 {
        return vec![0; dw * dh * 3];
    }
    let mut out = vec![0u8; dw * dh * 3];
    for y in 0..dh {
        let sy = (y * sh / dh).min(sh - 1);
        for x in 0..dw {
            let sx = (x * sw / dw).min(sw - 1);
            let si = (sy * sw + sx) * 3;
            let di = (y * dw + x) * 3;
            out[di..di + 3].copy_from_slice(&src[si..si + 3]);
        }
    }
    out
}

pub fn encode_jpeg(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((width * height / 4) as usize);
    let encoder = jpeg_encoder::Encoder::new(&mut out, 72);
    encoder
        .encode(rgb, width as u16, height as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|error| format!("JPEG 编码失败：{error}"))?;
    Ok(out)
}

pub fn make_black_jpeg(width: u32, height: u32) -> Result<Vec<u8>, String> {
    let rgb = vec![0u8; (width.max(1) * height.max(1) * 3) as usize];
    encode_jpeg(&rgb, width.max(1), height.max(1))
}

#[tauri::command]
pub fn pc_camera_list(manager: tauri::State<'_, PcCameraManager>) -> Vec<CameraDeviceInfo> {
    manager.list_devices()
}

#[tauri::command]
pub fn pc_camera_status(manager: tauri::State<'_, PcCameraManager>) -> PcCameraStatus {
    manager.status()
}

#[tauri::command]
pub fn pc_camera_enable(manager: tauri::State<'_, PcCameraManager>, device_index: Option<u32>) -> Result<PcCameraStatus, String> {
    manager.enable(device_index)
}

#[tauri::command]
pub fn pc_camera_prewarm(manager: tauri::State<'_, PcCameraManager>, device_index: Option<u32>) {
    manager.prewarm(device_index);
}

#[tauri::command]
pub fn pc_camera_disable(manager: tauri::State<'_, PcCameraManager>) -> PcCameraStatus {
    manager.disable()
}

#[tauri::command]
pub fn pc_camera_set_paused(manager: tauri::State<'_, PcCameraManager>, paused: bool) -> PcCameraStatus {
    manager.set_paused(paused)
}

#[tauri::command]
pub fn pc_camera_set_masked(manager: tauri::State<'_, PcCameraManager>, masked: bool) -> PcCameraStatus {
    manager.set_masked(masked)
}

#[tauri::command]
pub fn pc_camera_set_mirror(manager: tauri::State<'_, PcCameraManager>, mirror: bool) -> PcCameraStatus {
    manager.set_mirror(mirror)
}

#[tauri::command]
pub fn pc_camera_set_zoom(manager: tauri::State<'_, PcCameraManager>, zoom: f32) -> Result<PcCameraStatus, String> {
    manager.set_zoom(zoom)
}

#[tauri::command]
pub fn pc_camera_snapshot(manager: tauri::State<'_, PcCameraManager>) -> Result<CameraFrame, String> {
    manager.snapshot()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_validation_rejects_out_of_range() {
        let manager = PcCameraManager::new();
        assert!(manager.set_zoom(0.9).is_err());
        assert!(manager.set_zoom(4.1).is_err());
        assert!(manager.set_zoom(1.0).is_ok());
        assert!(manager.set_zoom(4.0).is_ok());
    }

    #[test]
    fn mask_produces_black_frame_with_valid_jpeg() {
        let jpeg = make_black_jpeg(64, 48).unwrap();
        assert!(jpeg.len() > 100);
        assert_eq!(&jpeg[0..2], &[0xff, 0xd8]);
        assert_eq!(&jpeg[jpeg.len() - 2..], &[0xff, 0xd9]);
    }

    #[test]
    fn mirror_and_zoom_transform_keeps_dimensions_and_flips_pixels() {
        let mut src = vec![0u8; 4 * 2 * 3];
        for i in 0..8 {
            src[i * 3] = i as u8;
        }
        let out = apply_mirror_zoom(&src, 4, 2, true, 1.0);
        assert_eq!(out.len(), src.len());
        assert_eq!(out[0], src[(3 * 3) + 0]);
        let out_zoom = apply_mirror_zoom(&src, 4, 2, false, 2.0);
        assert_eq!(out_zoom.len(), src.len());
    }

    #[test]
    fn clone_drop_does_not_stop_capture() {
        let manager = PcCameraManager::new();
        let stop_flag = manager.stop.clone();
        let clone = manager.clone();
        drop(clone);
        assert!(!stop_flag.load(Ordering::Relaxed), "克隆体释放后不应置位采集停止标志");
        let clone2 = manager.clone();
        drop(manager);
        assert!(!stop_flag.load(Ordering::Relaxed), "仍有存活句柄时不得停止采集");
        drop(clone2);
        assert!(stop_flag.load(Ordering::Relaxed), "最后一个句柄释放后应停止采集");
    }

    #[test]
    fn status_defaults_are_safe_off_by_default() {
        let status = PcCameraManager::new().status();
        assert!(!status.enabled);
        assert!(!status.running);
        assert!(!status.audio);
        assert_eq!(status.zoom, 1.0);
        assert_eq!(status.target_fps, 15);
    }

    #[test]
    #[ignore = "需要本机真实摄像头，手动执行验证枚举、首帧时延、预览帧率与启停稳定性"]
    fn real_camera_smoke() {
        let manager = PcCameraManager::new();
        let devices = manager.list_devices();
        println!("cameras: {:?}", devices);
        assert!(!devices.is_empty(), "本机未检测到摄像头");
        let index = devices[0].index;

        // 预热（等价于打开 PC 摄像头页面时后台做的事）
        let warm = camera_pool::prewarm(index).expect("预热摄像头失败");
        println!("prewarm_ms={warm}");

        let started = std::time::Instant::now();
        let status = manager.enable(Some(index)).expect("打开摄像头失败");
        assert!(status.enabled);
        let mut first_frame_ms = None;
        while started.elapsed() < Duration::from_secs(5) {
            if let Ok(frame) = manager.snapshot() {
                first_frame_ms = Some((started.elapsed().as_millis(), frame.byte_length));
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let (first_ms, first_bytes) = first_frame_ms.expect("5s 内没有首帧");
        println!("first_frame_ms={first_ms} first_frame_bytes={first_bytes}");
        assert!(first_ms <= 1500, "首帧时延 {first_ms}ms 超过 1.5s");

        std::thread::sleep(Duration::from_secs(8));
        let running = manager.status();
        println!(
            "steady: fps={} bitrate_kbps={} width={} height={} seq={}",
            running.actual_fps, running.bitrate_kbps, running.width, running.height, running.frame_seq
        );
        assert!(running.actual_fps >= 10.0, "预览帧率 {}fps 低于 10fps", running.actual_fps);

        manager.disable();
        assert!(!manager.status().enabled);

        // 二次启用（句柄池复用，应显著快于首次）
        let started = std::time::Instant::now();
        manager.enable(Some(index)).expect("二次打开摄像头失败");
        let mut warm_first_ms = None;
        while started.elapsed() < Duration::from_secs(5) {
            if manager.snapshot().is_ok() {
                warm_first_ms = Some(started.elapsed().as_millis());
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        println!("warm_first_frame_ms={:?}", warm_first_ms);
        assert!(warm_first_ms.unwrap_or(u128::MAX) <= 1500, "二次启用首帧超时");
        manager.disable();

        // 启停循环：默认 20 轮，可用 QS_SMOKE_CYCLES 覆盖（NFR-PCM-11 验收口径为连续启停 50 次）
        let cycles: u32 = std::env::var("QS_SMOKE_CYCLES")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(20);
        for round in 0..cycles {
            manager.enable(Some(index)).expect("重复启用失败");
            std::thread::sleep(Duration::from_millis(120));
            manager.disable();
            if round % 10 == 0 {
                println!("cycle {round} ok, enabled={}", manager.status().enabled);
            }
        }
        println!("enable/disable cycles={cycles} ok");
    }

    #[test]
    #[ignore = "长稳浸泡：QS_SOAK_MINUTES 指定分钟数（默认 2），用于 2h 稳定性证据"]
    fn real_camera_soak() {
        let minutes: u64 = std::env::var("QS_SOAK_MINUTES")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(2);
        let manager = PcCameraManager::new();
        let devices = manager.list_devices();
        assert!(!devices.is_empty(), "本机未检测到摄像头");
        let index = devices[0].index;
        println!("pid={} minutes={minutes}", std::process::id());
        let _ = camera_pool::prewarm(index);
        manager.enable(Some(index)).expect("打开摄像头失败");
        let started = std::time::Instant::now();
        let mut last_seq = 0u64;
        let mut stalled = 0u32;
        while started.elapsed() < Duration::from_secs(minutes * 60) {
            std::thread::sleep(Duration::from_secs(10));
            let status = manager.status();
            println!(
                "t={}s fps={} seq={} bitrate_kbps={} err={:?}",
                started.elapsed().as_secs(),
                status.actual_fps,
                status.frame_seq,
                status.bitrate_kbps,
                status.last_error.as_ref().map(|error| error.code.clone())
            );
            if status.frame_seq <= last_seq {
                stalled += 1;
            } else {
                stalled = 0;
            }
            last_seq = status.frame_seq;
            assert!(stalled < 6, "连续 60s 无新帧，判定采集停滞");
            assert!(status.running, "采集线程异常退出");
        }
        manager.disable();
        println!("soak_done frames={last_seq}");
    }
}