use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MjpegEndpoint {
    pub url: String,
    pub content_type: String,
    pub transport: String,
    pub stream: String,
}

/// QuietSentry Android 端主/子码流端点；只有 HTTPS 端口可生成可播放地址。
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
        "main" | "sub" => stream,
        _ => return Err("码流只能是 main 或 sub".into()),
    };
    Ok(MjpegEndpoint {
        url: format!("https://{host}:{port}/api/stream/{stream}.mjpeg"),
        content_type: "multipart/x-mixed-replace; boundary=--qs-frame".into(),
        transport: "HTTPS".into(),
        stream: stream.into(),
    })
}

// MJPEG 分帧解析器：单元测试已锁定跨 chunk 分帧行为，流式拉流任务接线后启用。
#[allow(dead_code)]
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_https_main_and_sub_endpoints() {
        let main = build_mjpeg_endpoint("192.168.1.20", 8443, "main").unwrap();
        assert_eq!(main.url, "https://192.168.1.20:8443/api/stream/main.mjpeg");
        assert_eq!(main.transport, "HTTPS");
        let sub = build_mjpeg_endpoint("front-door.local", 9443, "sub").unwrap();
        assert_eq!(sub.url, "https://front-door.local:9443/api/stream/sub.mjpeg");
        assert!(sub.content_type.contains("x-mixed-replace"));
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
        let mut parser = MjpegBoundaryParser::new("qs-frame");
        let frame1 = [0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9];
        let frame2 = [0xFF, 0xD8, 9, 8, 0xFF, 0xD9];
        let mut bytes = Vec::new();
        for frame in [&frame1[..], &frame2[..]] {
            bytes.extend_from_slice(b"--qs-frame\r\nContent-Type: image/jpeg\r\n\r\n");
            bytes.extend_from_slice(frame);
            bytes.extend_from_slice(b"\r\n");
        }
        bytes.extend_from_slice(b"--qs-frame\r\n");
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
        let mut parser = MjpegBoundaryParser::new("qs-frame");
        let bytes = b"--qs-frame\r\nContent-Type: text/plain\r\n\r\nno image\r\n--qs-frame\r\n";
        assert!(parser.push(bytes).is_empty());
    }
}
