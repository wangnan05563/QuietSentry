#!/usr/bin/env python3
"""第三方集成端点探测：Web 控制台 / 状态 / ONVIF SOAP / 关闭集成。

集成凭据来自设置页（admin + 访问令牌），只在本脚本内以参数传入，
避免把令牌写进配置或提交入库。认证失败只允许试 1 次：
服务端连续 5 次失败会锁定 10 分钟，压测前必须保留正确凭据的可用性。
"""
import argparse
import base64
import json
import os
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def basic(user, pwd):
    return "Basic " + base64.b64encode(f"{user}:{pwd}".encode()).decode()


def call(base, method, path, auth=None, body=None, ctype=None, timeout=15):
    req = urllib.request.Request(base.rstrip("/") + path, data=body, method=method)
    if auth:
        req.add_header("Authorization", auth)
    if ctype:
        req.add_header("Content-Type", ctype)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return {"code": resp.status, "ms": round((time.perf_counter() - t0) * 1000, 1),
                    "bytes": len(raw), "sample": raw[:160].decode("utf-8", "replace")}
    except urllib.error.HTTPError as e:
        raw = e.read()
        return {"code": e.code, "ms": round((time.perf_counter() - t0) * 1000, 1),
                "bytes": len(raw), "sample": raw[:160].decode("utf-8", "replace")}


def soap(action_body):
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" '
        'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" '
        'xmlns:tev="http://www.onvif.org/ver10/events/wsdl">'
        f"<s:Body>{action_body}</s:Body></s:Envelope>"
    ).encode()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--user", default="admin")
    ap.add_argument("--password", required=True)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "results", "integration_endpoints.json"))
    ap.add_argument("--keep-enabled", action="store_true", help="跳过最后的关闭集成步骤")
    args = ap.parse_args()

    auth = basic(args.user, args.password)
    out = {}

    out["web"] = call(args.base, "GET", "/web", auth)
    out["integration_state"] = call(args.base, "GET", "/api/integration", auth)
    out["bad_credentials"] = call(args.base, "GET", "/api/integration", basic(args.user, "wrong-once"))

    out["onvif_capabilities"] = call(
        args.base, "POST", "/onvif/device_service", auth,
        soap("<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>"),
        "application/soap+xml")
    out["onvif_profiles"] = call(
        args.base, "POST", "/onvif/media_service", auth,
        soap("<trt:GetProfiles/>"), "application/soap+xml")
    out["onvif_stream_uri"] = call(
        args.base, "POST", "/onvif/media_service", auth,
        soap("<trt:GetStreamUri><trt:ProfileToken>main</trt:ProfileToken>"
             "<trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
             "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
             "</trt:GetStreamUri>"), "application/soap+xml")
    out["onvif_pull_messages"] = call(
        args.base, "POST", "/onvif/events_service", auth,
        soap("<tev:PullMessages><tev:Timeout>PT1S</tev:Timeout><tev:MessageLimit>1</tev:MessageLimit>"
             "</tev:PullMessages>"), "application/soap+xml", timeout=20)

    if not args.keep_enabled:
        out["integration_disable"] = call(args.base, "POST", "/api/integration/disable", auth, body=b"")
        time.sleep(0.5)
        out["integration_after_disable"] = call(args.base, "GET", "/web", auth)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    for k, v in out.items():
        print(f"{k:26} code={v['code']:<4} {v['ms']:>8}ms {v['bytes']:>7}B  {v['sample'][:70]!r}")
    print(f"[saved] {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
