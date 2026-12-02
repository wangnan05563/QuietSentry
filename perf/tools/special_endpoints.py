#!/usr/bin/env python3
"""非 JMX 可覆盖端点的专项探测：长连接、二进制、控制类与第三方集成。

为什么需要单独一层：回放引擎只发请求头、不读响应体，也不维持长连接，
因此 MJPEG 直播、63MB 片段下载、PCM 对讲、硬件控制与 401/404 鉴权路径
必须用原生 socket / http.client 才能测到真实行为。
"""
import argparse
import json
import os
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def load_token(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read().strip()


def http_call(base, method, path, token=None, body=None, headers=None, timeout=10):
    req = urllib.request.Request(base.rstrip("/") + path, data=body, method=method)
    if token:
        req.add_header("X-Auth-Token", token)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
            return {"code": resp.status, "ms": round((time.perf_counter() - t0) * 1000, 1),
                    "bytes": len(data), "body": data[:200].decode("utf-8", "replace")}
    except urllib.error.HTTPError as e:
        raw = e.read()
        return {"code": e.code, "ms": round((time.perf_counter() - t0) * 1000, 1),
                "bytes": len(raw), "body": raw[:200].decode("utf-8", "replace")}


def mjpeg_probe(host, port, token, seconds=3.0, buf_size=256 * 1024):
    """建立一条 MJPEG 连接并统计首帧时间、帧数与字节数。"""
    t0 = time.perf_counter()
    s = socket.create_connection((host, port), timeout=10)
    s.sendall((
        f"GET /api/live?quality=main HTTP/1.1\r\nHost: {host}:{port}\r\n"
        f"X-Auth-Token: {token}\r\nConnection: close\r\n\r\n"
    ).encode())
    first_frame_ms = None
    frames, total = 0, 0
    header_done = False
    head = b""
    deadline = t0 + seconds
    s.settimeout(1.0)
    try:
        while time.perf_counter() < deadline:
            try:
                chunk = s.recv(buf_size)
            except socket.timeout:
                continue
            if not chunk:
                break
            total += len(chunk)
            if not header_done:
                head += chunk[:512]
            if not header_done and b"\r\n\r\n" in chunk:
                header_done = True
                first_frame_ms = round((time.perf_counter() - t0) * 1000, 1)
            frames += chunk.count(b"--quietsentry-frame")
            if not header_done and b"429" in head:
                break
    finally:
        s.close()
    status = 429 if b" 429 " in head.split(b"\r\n", 1)[0] + b" " else 200
    return {"first_byte_ms": first_frame_ms, "frames_in_window": frames,
            "bytes": total, "seconds": round(time.perf_counter() - t0, 2),
            "status": status,
            "kbps": round(total * 8 / 1000 / max(0.001, time.perf_counter() - t0), 1)}


def live_concurrency(host, port, token, n=5, seconds=4.0):
    """并发 n 路直播，返回每路的摘要与是否触发 429。"""
    results = []

    def worker(i):
        results.append({"lane": i, **mjpeg_probe(host, port, token, seconds)})

    ths = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in ths:
        t.start()
    time.sleep(0.8)  # 等 5 路都建立后再打第 6 路
    overflow = mjpeg_probe(host, port, token, seconds=1.5)
    for t in ths:
        t.join()
    return {"lanes": results, "overflow": overflow}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--token-file", required=True)
    ap.add_argument("--host", required=True)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "results", "special_endpoints.json"))
    ap.add_argument("--skip-live", action="store_true")
    args = ap.parse_args()

    token = load_token(args.token_file)
    out = {}

    # 1) 公开端点与配对错误路径（不消耗配对名额）
    out["info"] = http_call(args.base, "GET", "/api/info")
    out["pair_bad_json"] = http_call(args.base, "POST", "/api/pair", body=b"not-json",
                                     headers={"Content-Type": "application/json"})
    out["pair_missing_key"] = http_call(args.base, "POST", "/api/pair", body=b'{"code":"000000"}',
                                        headers={"Content-Type": "application/json"})
    out["pair_bad_code"] = http_call(
        args.base, "POST", "/api/pair",
        body=json.dumps({"publicKey": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE", "code": "000000"}).encode(),
        headers={"Content-Type": "application/json"})

    # 2) 鉴权失败路径
    out["status_no_token"] = http_call(args.base, "GET", "/api/status")
    out["status_bad_token"] = http_call(args.base, "GET", "/api/status", token="invalid-token")
    out["leave_bad_token"] = http_call(args.base, "POST", "/api/leave", token="invalid-token")

    # 3) Owner 可安全调用的写接口（目标不存在，不破坏现有授权）
    out["revoke_missing_target"] = http_call(
        args.base, "POST", "/api/revoke", token=token, body=b'{"token":"not-exist"}',
        headers={"Content-Type": "application/json"})
    out["revoke_bad_json"] = http_call(args.base, "POST", "/api/revoke", token=token, body=b"xx",
                                       headers={"Content-Type": "application/json"})

    # 4) 硬件控制：夜间禁用与冷却属于业务预期，仍需覆盖状态机
    out["siren"] = http_call(args.base, "POST", "/api/siren", token=token, body=b"")
    out["siren_stop"] = http_call(args.base, "POST", "/api/siren/stop", token=token, body=b"")
    out["torch"] = http_call(args.base, "POST", "/api/torch", token=token, body=b"")
    out["torch_stop"] = http_call(args.base, "POST", "/api/torch/stop", token=token, body=b"")
    time.sleep(0.2)
    out["torch_cooldown"] = http_call(args.base, "POST", "/api/torch", token=token, body=b"")

    # 5) 对讲：16kHz mono 16bit，64KB 静音 = 2s 音频（服务端阻塞写入）
    pcm = b"\x00" * 65536
    out["talk_64k"] = http_call(args.base, "POST", "/api/talk", token=token, body=pcm,
                                headers={"Content-Type": "application/octet-stream"}, timeout=20)
    out["talk_empty"] = http_call(args.base, "POST", "/api/talk", token=token, body=b"")

    # 6) 第三方集成未开启时的收敛行为（应统一 404，不暴露端点存在）
    out["web_disabled"] = http_call(args.base, "GET", "/web")
    out["integration_disabled"] = http_call(args.base, "GET", "/api/integration")
    out["onvif_disabled"] = http_call(
        args.base, "POST", "/onvif/device_service",
        body=b'<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">'
             b"<s:Body/></s:Envelope>",
        headers={"Content-Type": "application/soap+xml"})
    out["integration_disable_unauth"] = http_call(args.base, "POST", "/api/integration/disable")

    # 7) 大文件完整下载（JMX 模式只测到首包，这里测真实吞吐）
    t0 = time.perf_counter()
    dl = http_call(args.base, "GET", "/api/clip?id=32&part=main", token=token, timeout=120)
    dl["elapsed_s"] = round(time.perf_counter() - t0, 2)
    dl["mbps"] = round(dl["bytes"] * 8 / 1e6 / max(0.001, dl["elapsed_s"]), 1)
    out["clip_full"] = dl

    # 8) MJPEG 直播：单路 / 5 路并发 / 第 6 路溢出
    if not args.skip_live:
        out["live_single"] = mjpeg_probe(args.host, args.port, token, seconds=3.0)
        out["live_5lanes"] = live_concurrency(args.host, args.port, token, n=5, seconds=4.0)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    for k, v in out.items():
        if isinstance(v, dict) and "code" in v:
            print(f"{k:28} code={v['code']:<4} {v.get('ms')}ms {v.get('bytes')}B")
        else:
            print(f"{k:28} {json.dumps(v, ensure_ascii=False)[:160]}")
    print(f"[saved] {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
