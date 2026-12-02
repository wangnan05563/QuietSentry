use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const SERVICE_TYPE: &str = "_quietsentry._tcp.local.";
const DEFAULT_TIMEOUT_MS: u64 = 3_000;
const MAX_TIMEOUT_MS: u64 = 10_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDevice {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub addresses: Vec<String>,
    pub fullname: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryReport {
    pub devices: Vec<DiscoveredDevice>,
    pub manual_fallback: bool,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub elapsed_ms: u64,
}

pub fn select_ipv4(addresses: &[String]) -> Option<String> {
    let usable = addresses
        .iter()
        .filter(|item| !item.starts_with("127.") && !item.starts_with("169.254."))
        .collect::<Vec<_>>();
    usable
        .iter()
        .find(|item| item.starts_with("192.168."))
        .or_else(|| usable.iter().find(|item| item.starts_with("10.")))
        .or_else(|| usable.iter().find(|item| item.starts_with("172.")))
        .or_else(|| usable.first())
        .map(|item| (*item).clone())
}

fn from_service_info(info: &ServiceInfo) -> Option<DiscoveredDevice> {
    let addresses = info
        .get_addresses_v4()
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    let host = select_ipv4(&addresses)?;
    let name = info
        .get_property_val_str("name")
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| info.get_fullname().trim_end_matches('.').to_string());
    let fingerprint = info
        .get_property_val_str("fp")
        .unwrap_or_default()
        .to_string();
    Some(DiscoveredDevice {
        name,
        host,
        // 设备同时开 HTTP(8080) 与 HTTPS(8443)；P0 只允许 HTTPS 配对。
        // 若沿用服务端口，发现结果永远被判 HTTP-only，用户无法配对——因此优先取 TXT 的 https 端口。
        port: secure_port(info),
        fingerprint,
        addresses,
        fullname: info.get_fullname().to_string(),
    })
}

/// TXT 里声明的 HTTPS 端口；缺失或非法时回退到服务端口（旧固件兼容）。
fn secure_port(info: &ServiceInfo) -> u16 {
    info.get_property_val_str("https")
        .and_then(|value| value.trim().parse::<u16>().ok())
        .filter(|port| *port >= 1024)
        .unwrap_or_else(|| info.get_port())
}

pub fn dedupe_devices(devices: Vec<DiscoveredDevice>) -> Vec<DiscoveredDevice> {
    let mut by_key = HashMap::<String, DiscoveredDevice>::new();
    for device in devices {
        let key = if device.fingerprint.is_empty() {
            device.fullname.to_ascii_lowercase()
        } else {
            device.fingerprint.to_ascii_lowercase()
        };
        match by_key.get_mut(&key) {
            Some(existing) => {
                if !device.addresses.is_empty() {
                    for address in &device.addresses {
                        if !existing.addresses.contains(address) {
                            existing.addresses.push(address.clone());
                        }
                    }
                    if let Some(preferred) = select_ipv4(&existing.addresses) {
                        existing.host = preferred;
                    }
                }
                existing.port = device.port;
                if existing.name.is_empty() {
                    existing.name = device.name;
                }
            }
            None => {
                by_key.insert(key, device);
            }
        }
    }
    let mut values = by_key.into_values().collect::<Vec<_>>();
    values.sort_by(|left, right| left.name.cmp(&right.name));
    values
}

fn discover_blocking(timeout_ms: u64) -> DiscoveryReport {
    let started = Instant::now();
    let timeout_ms = timeout_ms.clamp(300, MAX_TIMEOUT_MS);
    let daemon = match ServiceDaemon::new() {
        Ok(daemon) => daemon,
        Err(error) => {
            return DiscoveryReport {
                devices: Vec::new(),
                manual_fallback: true,
                error_code: Some("mdns_start_failed".to_string()),
                error_message: Some(format!("mDNS 服务无法启动：{error}")),
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    };
    let receiver = match daemon.browse(SERVICE_TYPE) {
        Ok(receiver) => receiver,
        Err(error) => {
            let _ = daemon.shutdown();
            return DiscoveryReport {
                devices: Vec::new(),
                manual_fallback: true,
                error_code: Some("mdns_browse_failed".to_string()),
                error_message: Some(format!("mDNS 浏览失败：{error}")),
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    };
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut devices = Vec::new();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                if let Some(device) = from_service_info(&info) {
                    devices.push(device);
                }
            }
            Ok(_) => {}
            Err(flume::RecvTimeoutError::Timeout) => break,
            Err(flume::RecvTimeoutError::Disconnected) => {
                return DiscoveryReport {
                    devices: dedupe_devices(devices),
                    manual_fallback: true,
                    error_code: Some("mdns_disconnected".to_string()),
                    error_message: Some("mDNS 事件通道提前断开".to_string()),
                    elapsed_ms: started.elapsed().as_millis() as u64,
                };
            }
        }
    }
    let _ = daemon.shutdown();
    let devices = dedupe_devices(devices);
    let elapsed_ms = started.elapsed().as_millis() as u64;
    DiscoveryReport {
        manual_fallback: devices.is_empty(),
        error_code: None,
        error_message: None,
        devices,
        elapsed_ms,
    }
}

#[tauri::command]
pub async fn discover_devices(timeout_ms: Option<u64>) -> Result<DiscoveryReport, String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    tauri::async_runtime::spawn_blocking(move || discover_blocking(timeout))
        .await
        .map_err(|error| format!("mDNS 任务失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::IpAddr;

    fn sample(fullname: &str, fp: &str, host: &str, port: u16, name: &str) -> DiscoveredDevice {
        DiscoveredDevice {
            name: name.to_string(),
            host: host.to_string(),
            port,
            fingerprint: fp.to_string(),
            addresses: vec![host.to_string()],
            fullname: fullname.to_string(),
        }
    }

    #[test]
    fn prefers_private_ipv4_and_skips_loopback() {
        assert_eq!(
            select_ipv4(&["127.0.0.1".into(), "169.254.2.3".into(), "10.0.0.8".into(), "192.168.1.42".into()]),
            Some("192.168.1.42".to_string())
        );
        assert_eq!(select_ipv4(&["127.0.0.1".into()]), None);
    }

    #[test]
    fn dedupes_by_fingerprint_and_merges_addresses() {
        let devices = dedupe_devices(vec![
            sample("QuietSentry-AA._quietsentry._tcp.local.", "SHA256:AA", "192.168.1.42", 8443, "前门"),
            sample("QuietSentry-AA._quietsentry._tcp.local.", "SHA256:AA", "10.0.0.42", 8443, "前门"),
            sample("QuietSentry-BB._quietsentry._tcp.local.", "", "192.168.1.43", 8443, "车库"),
        ]);
        assert_eq!(devices.len(), 2);
        let door = devices.iter().find(|item| item.fingerprint == "SHA256:AA").expect("door");
        assert_eq!(door.addresses.len(), 2);
        assert_eq!(door.host, "192.168.1.42");
    }

    #[test]
    fn prefers_txt_https_port_over_service_port() {
        // 设备服务端口是 8080，TXT 声明 https=8443：发现结果必须给 8443，否则 PC 端判 HTTP-only
        let ip: IpAddr = "192.168.1.42".parse().expect("ip");
        let properties: &[(&str, &str)] = &[("fp", "SHA256:AA"), ("https", "8443")];
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            "qs-txt-test",
            "qs-txt-test.local.",
            ip,
            8080,
            properties,
        )
        .expect("service info");
        assert_eq!(secure_port(&info), 8443);
    }

    #[test]
    fn falls_back_to_service_port_without_https() {
        let ip: IpAddr = "192.168.1.42".parse().expect("ip");
        let properties: &[(&str, &str)] = &[("fp", "SHA256:AA")];
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            "qs-txt-test",
            "qs-txt-test.local.",
            ip,
            8080,
            properties,
        )
        .expect("service info");
        assert_eq!(secure_port(&info), 8080);
    }

    #[test]
    fn discovers_locally_advertised_service() {
        use std::net::UdpSocket;
        let socket = UdpSocket::bind("0.0.0.0:0").expect("bind probe socket");
        socket.connect("8.8.8.8:80").expect("route probe");
        let local_ip = socket.local_addr().expect("local addr").ip();
        let advertiser = ServiceDaemon::new().expect("advertiser");
        let properties: &[(&str, &str)] = &[("fp", "SHA256:RUSTTEST"), ("name", "Rust 测试设备")];
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            "qs-rust-test",
            "qs-rust-test.local.",
            local_ip,
            8443,
            properties,
        )
        .expect("service info");
        advertiser.register(info).expect("register");
        std::thread::sleep(Duration::from_millis(1200));
        let report = discover_blocking(2500);
        let _ = advertiser.shutdown();
        assert!(
            report.devices.iter().any(|item| item.fingerprint == "SHA256:RUSTTEST"),
            "未发现本机广播: {:?}",
            report
        );
        let found = report
            .devices
            .iter()
            .find(|item| item.fingerprint == "SHA256:RUSTTEST")
            .expect("found");
        assert_eq!(found.port, 8443);
        assert_eq!(found.name, "Rust 测试设备");
    }
}
