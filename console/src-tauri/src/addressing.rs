use serde::Serialize;
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

const MAX_HOST_LEN: usize = 253;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualTarget {
    pub host: String,
    pub port: u16,
    pub origin: String,
    pub http_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualProbe {
    pub target: ManualTarget,
    pub reachable: bool,
    pub resolved_address: Option<String>,
    pub latency_ms: u128,
    pub classification: String,
    pub message: String,
}

fn normalize_host(input: &str) -> Result<String, String> {
    let mut host = input.trim().to_string();
    if host.is_empty() {
        return Err("请输入设备 IP 或主机名。".into());
    }
    if host.contains("://") || host.contains('/') || host.contains('\\') || host.contains('?') || host.contains('#') {
        return Err("只填写主机名或 IP，不要包含 https://、路径或查询参数。".into());
    }
    if host.contains('@') {
        return Err("设备地址不能包含用户信息。".into());
    }
    if host.len() > MAX_HOST_LEN + 2 {
        return Err("设备地址过长。".into());
    }
    if host.starts_with('[') && host.ends_with(']') {
        host = host[1..host.len() - 1].to_string();
    }
    if host.parse::<IpAddr>().is_ok() {
        return Ok(host);
    }
    if host.contains(':') {
        return Err("IPv6 地址请去掉方括号后再填写，且不要附加端口。".into());
    }
    if host.split('.').any(|part| part.is_empty()) {
        return Err("主机名格式不正确。".into());
    }
    if host.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')) {
        return Err("主机名只能包含字母、数字、点、连字符和下划线。".into());
    }
    Ok(host)
}

pub fn normalize_manual_target(host: &str, port: u16) -> Result<ManualTarget, String> {
    if port == 0 {
        return Err("端口必须在 1–65535 之间。".into());
    }
    let normalized = normalize_host(host)?;
    let display_host = if normalized.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{normalized}]")
    } else {
        normalized.clone()
    };
    let http_only = port == 80 || port == 8080;
    Ok(ManualTarget {
        host: normalized,
        port,
        origin: format!("https://{display_host}:{port}"),
        http_only,
    })
}

fn resolve_target(target: &ManualTarget) -> Result<Vec<SocketAddr>, String> {
    if let Ok(ip) = target.host.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, target.port)]);
    }
    let addresses: Vec<SocketAddr> = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .map_err(|error| format!("DNS 解析失败：{error}"))?
        .collect();
    if addresses.is_empty() {
        return Err("DNS 未返回可用地址。".into());
    }
    Ok(addresses)
}

fn probe_blocking(host: &str, port: u16, timeout_ms: u64) -> Result<ManualProbe, String> {
    let target = normalize_manual_target(host, port)?;
    if target.http_only {
        return Ok(ManualProbe {
            target,
            reachable: false,
            resolved_address: None,
            latency_ms: 0,
            classification: "insecure_http_only".into(),
            message: "该端口是 HTTP-only，P0 不允许配对或发送令牌。".into(),
        });
    }
    let addresses = resolve_target(&target)?;
    let timeout = Duration::from_millis(timeout_ms.clamp(200, 5000));
    let started = Instant::now();
    let mut last = String::from("probe_failed");
    let mut last_message = String::from("无法连接设备地址。");
    for address in addresses {
        match TcpStream::connect_timeout(&address, timeout) {
            Ok(_) => {
                return Ok(ManualProbe {
                    target,
                    reachable: true,
                    resolved_address: Some(address.to_string()),
                    latency_ms: started.elapsed().as_millis(),
                    classification: "reachable".into(),
                    message: "TCP 端口可达；配对前仍需核对设备证书指纹。".into(),
                });
            }
            Err(error) => {
                last = match error.kind() {
                    ErrorKind::ConnectionRefused => "connection_refused",
                    ErrorKind::TimedOut | ErrorKind::WouldBlock => "timeout",
                    ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable => "network_unreachable",
                    _ => "probe_failed",
                }
                .to_string();
                last_message = match last.as_str() {
                    "connection_refused" => "连接被拒绝：设备未监听该端口，或模拟器端口未转发。",
                    "timeout" => "连接超时：请检查 IP、端口、跨网段路由或防火墙。",
                    "network_unreachable" => "网络不可达：请检查局域网或 VPN 通道。",
                    _ => "无法连接设备地址，请检查 IP 与端口。",
                }
                .to_string();
            }
        }
    }
    Ok(ManualProbe {
        target,
        reachable: false,
        resolved_address: None,
        latency_ms: started.elapsed().as_millis(),
        classification: last,
        message: last_message,
    })
}

#[tauri::command]
pub async fn probe_manual_target(host: String, port: u16, timeout_ms: Option<u64>) -> Result<ManualProbe, String> {
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&host, port, timeout_ms.unwrap_or(1500)))
        .await
        .map_err(|error| format!("probe_task_failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn normalizes_hostname_and_requires_https_port() {
        let target = normalize_manual_target("  Camera-Lab.local  ", 8443).unwrap();
        assert_eq!(target.host, "Camera-Lab.local");
        assert_eq!(target.port, 8443);
        assert_eq!(target.origin, "https://Camera-Lab.local:8443");
        assert!(!target.http_only);
    }

    #[test]
    fn rejects_urls_paths_and_embedded_ports() {
        assert!(normalize_manual_target("https://192.168.1.4", 8443).is_err());
        assert!(normalize_manual_target("192.168.1.4/api/info", 8443).is_err());
        assert!(normalize_manual_target("192.168.1.4:8443", 8443).is_err());
        assert!(normalize_manual_target("", 8443).is_err());
        assert!(normalize_manual_target("192.168.1.4", 0).is_err());
    }

    #[test]
    fn formats_ipv6_and_marks_http_only() {
        let target = normalize_manual_target("[fe80::1]", 8443).unwrap();
        assert_eq!(target.origin, "https://[fe80::1]:8443");
        let http = normalize_manual_target("192.168.1.57", 8080).unwrap();
        assert!(http.http_only);
    }

    #[test]
    fn probes_a_real_local_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept = std::thread::spawn(move || {
            let _ = listener.accept();
        });
        let probe = probe_blocking("127.0.0.1", port, 1000).unwrap();
        assert!(probe.reachable);
        assert_eq!(probe.classification, "reachable");
        assert!(probe.latency_ms < 1000);
        accept.join().unwrap();
    }

    #[test]
    fn refuses_http_only_without_probe() {
        let probe = probe_blocking("127.0.0.1", 8080, 1000).unwrap();
        assert!(!probe.reachable);
        assert_eq!(probe.classification, "insecure_http_only");
    }
}
