#!/usr/bin/env python3
"""ONVIF 真实客户端路径验证：WS-Discovery + WS-Security PasswordDigest。

为什么单独写：integration_endpoints.py 走 Basic 认证，而 Home Assistant / onvif-zeep /
多数 NVR 默认发 WS-Security UsernameToken（Digest），两者在服务端是不同代码分支
（onvifTokenOk 的 digest 校验）。本脚本按标准客户端的报文形态发请求，补齐这条外部路径。
用法：python onvif_client.py --base http://<ip>:8080 --password <token> [--discovery]
"""
import argparse
import base64
import hashlib
import json
import os
import socket
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
WSDL_NS = (
    'xmlns:s="http://www.w3.org/2003/05/soap-envelope" '
    'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" '
    'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" '
    'xmlns:tev="http://www.onvif.org/ver10/events/wsdl" '
    'xmlns:tt="http://www.onvif.org/ver10/schema"'
)


def ws_security(user, token):
    """标准 ONVIF UsernameToken：Nonce 为随机 16 字节，Digest=SHA1(nonce+created+password)。"""
    nonce = os.urandom(16)
    created = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    digest = base64.b64encode(hashlib.sha1(nonce + created.encode() + token.encode()).digest()).decode()
    nonce_b64 = base64.b64encode(nonce).decode()
    return (
        '<s:Header><wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/'
        'oasis-200401-wss-wssecurity-secext-1.0.xsd" '
        'xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">'
        "<wsse:UsernameToken>"
        f"<wsse:Username>{user}</wsse:Username>"
        "<wsse:Password Type=\"http://docs.oasis-open.org/wss/2004/01/"
        'oasis-200401-wss-username-token-profile-1.0#PasswordDigest">'
        f"{digest}</wsse:Password>"
        "<wsse:Nonce EncodingType=\"http://docs.oasis-open.org/wss/2004/01/"
        'oasis-200401-wss-soap-message-security-1.0#Base64Binary">'
        f"{nonce_b64}</wsse:Nonce>"
        f"<wsu:Created>{created}</wsu:Created>"
        "</wsse:UsernameToken></wsse:Security></s:Header>"
    )


def envelope(body, header=""):
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<s:Envelope {WSDL_NS}>{header}<s:Body>{body}</s:Body></s:Envelope>'
    ).encode()


def post(base, path, body, timeout=15):
    req = urllib.request.Request(base.rstrip("/") + path, data=body, method="POST")
    req.add_header("Content-Type", "application/soap+xml; charset=utf-8")
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (time.perf_counter() - started) * 1000, raw
    except urllib.error.HTTPError as e:
        return e.code, (time.perf_counter() - started) * 1000, e.read()


def discovery_probe(timeout=3.0, local_ip=None):
    """WS-Discovery：组播 Probe，期待设备回 ProbeMatch（含 XAddrs）。

    local_ip 必须显式指定：本机常有多张网卡（VPN/虚拟网卡），不指定时组播出口
    由系统选择，实测会走错网卡导致设备收不到 Probe——这不是设备端的问题。
    """
    message_id = f"uuid:{uuid.uuid4()}"
    probe = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
        'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
        'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        "<e:Header>"
        f"<w:MessageID>{message_id}</w:MessageID>"
        "<w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>"
        "<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>"
        "</e:Header>"
        "<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body>"
        "</e:Envelope>"
    ).encode()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    if local_ip:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))
    sock.settimeout(timeout)
    try:
        sock.sendto(probe, ("239.255.255.250", 3702))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, addr = sock.recvfrom(8192)
            except socket.timeout:
                break
            text = data.decode("utf-8", "replace")
            if "ProbeMatch" in text:
                import re

                xaddrs = re.search(r"<[^>]*XAddrs[^>]*>([^<]+)<", text)
                return {"from": addr[0], "xaddrs": xaddrs.group(1).strip() if xaddrs else None}
        return {"from": None, "xaddrs": None}
    finally:
        sock.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--user", default="admin")
    ap.add_argument("--password", required=True)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "results", "onvif_client.json"))
    ap.add_argument("--skip-discovery", action="store_true")
    ap.add_argument("--local-ip", help="组播出口网卡地址（多网卡机器必须指定）")
    args = ap.parse_args()

    security = ws_security(args.user, args.password)
    results = {}

    if not args.skip_discovery:
        results["ws_discovery"] = discovery_probe(local_ip=args.local_ip)

    checks = [
        ("get_system_date_time", "/onvif/device_service",
         "<tds:GetSystemDateAndTime/>", ""),
        ("get_device_information", "/onvif/device_service",
         "<tds:GetDeviceInformation/>", security),
        ("get_capabilities", "/onvif/device_service",
         "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>", security),
        ("get_services", "/onvif/device_service", "<tds:GetServices/>", security),
        ("get_profiles", "/onvif/media_service", "<trt:GetProfiles/>", security),
        ("get_stream_uri_main", "/onvif/media_service",
         "<trt:GetStreamUri><trt:ProfileToken>main</trt:ProfileToken>"
         "<trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
         "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
         "</trt:GetStreamUri>", security),
        ("get_stream_uri_sub", "/onvif/media_service",
         "<trt:GetStreamUri><trt:ProfileToken>sub</trt:ProfileToken>"
         "<trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
         "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
         "</trt:GetStreamUri>", security),
        ("get_snapshot_uri", "/onvif/media_service", "<trt:GetSnapshotUri/>", security),
        ("get_event_properties", "/onvif/events_service", "<tev:GetEventProperties/>", security),
        ("create_subscription", "/onvif/events_service",
         "<tev:CreatePullPointSubscription/>", security),
        ("pull_messages", "/onvif/events_service",
         "<tev:PullMessages><tev:Timeout>PT2S</tev:Timeout><tev:MessageLimit>5</tev:MessageLimit>"
         "</tev:PullMessages>", security),
        ("renew", "/onvif/events_service", "<tev:Renew><tev:TerminationTime>PT60S</tev:TerminationTime></tev:Renew>", security),
        ("unsubscribe", "/onvif/events_service", "<tev:Unsubscribe/>", security),
    ]

    for name, path, body, header in checks:
        code, ms, raw = post(args.base, path, envelope(body, header))
        text = raw.decode("utf-8", "replace")
        fault = "Fault" in text
        detail = ""
        if name.startswith("get_stream_uri"):
            import re

            match = re.search(r"<[^>]*Uri>([^<]+)<", text)
            detail = match.group(1) if match else ""
        if name == "get_profiles":
            import re

            detail = ",".join(re.findall(r'token="(main|sub)"', text))
        results[name] = {"code": code, "ms": round(ms, 1), "fault": fault, "detail": detail}

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(results, fh, ensure_ascii=False, indent=2)
    for key, value in results.items():
        print(f"{key:24} {json.dumps(value, ensure_ascii=False)}")
    print(f"[saved] {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
