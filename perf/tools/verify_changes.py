#!/usr/bin/env python3
"""针对本轮优化的真机验证：对讲延迟、keep-alive、事件游标、片段并发限流。

只做功能与关键指标验证，不替代完整压测：
- 对讲：64KB 请求耗时应从 ~1989ms 降到 <30ms；
- keep-alive：同一连接连发 20 个请求，响应头必须是 keep-alive；
- 游标：limit=2 返回 nextCursor，用 before 翻页不重复；
- 片段限流：3 路并发应有 1 路 429（读到状态码即断开，不整段下载 63MB）。
"""
import argparse
import base64
import http.client
import json
import socket
import sys
import threading
import time


def read_token(path):
    return open(path, encoding="utf-8").read().strip()


def conn(host, port, timeout=15):
    return http.client.HTTPConnection(host, port, timeout=timeout)


def timed_call(host, port, method, path, token, body=None, headers=None):
    c = conn(host, port)
    h = {"X-Auth-Token": token}
    h.update(headers or {})
    t0 = time.perf_counter()
    try:
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        payload = r.read()
        return {"code": r.status, "ms": round((time.perf_counter() - t0) * 1000, 1),
                "connection": r.getheader("Connection"), "bytes": len(payload),
                "body": payload[:160].decode("utf-8", "replace")}
    finally:
        c.close()


def keep_alive_test(host, port, token, n=20):
    """单连接连发 n 个请求，验证复用与逐请求延迟。"""
    c = conn(host, port)
    latencies, headers = [], []
    try:
        for _ in range(n):
            t0 = time.perf_counter()
            c.request("GET", "/api/status", headers={"X-Auth-Token": token})
            r = c.getresponse()
            r.read()
            latencies.append(round((time.perf_counter() - t0) * 1000, 1))
            headers.append(r.getheader("Connection"))
    finally:
        c.close()
    return {"requests": n, "keep_alive_headers": sorted(set(h for h in headers if h)),
            "first_ms": latencies[0], "median_ms": sorted(latencies)[n // 2],
            "last_ms": latencies[-1], "all_ms": latencies}


def cursor_test(host, port, token):
    first = timed_call(host, port, "GET", "/api/events?limit=2", token)
    try:
        page1 = json.loads(first["body"])
    except json.JSONDecodeError:
        # body 被截断到 160 字节，重新取完整响应
        page1 = {}
    c = conn(host, port)
    c.request("GET", "/api/events?limit=2", headers={"X-Auth-Token": token})
    r = c.getresponse()
    page1 = json.loads(r.read())
    c.close()
    cursor = page1.get("nextCursor")
    page2 = {}
    if cursor is not None:
        c = conn(host, port)
        c.request("GET", f"/api/events?limit=2&before={cursor}", headers={"X-Auth-Token": token})
        r = c.getresponse()
        page2 = json.loads(r.read())
        c.close()
    ids1 = [e["id"] for e in page1.get("events", [])]
    ids2 = [e["id"] for e in page2.get("events", [])]
    return {"page1_ids": ids1, "nextCursor": cursor, "page2_ids": ids2,
            "overlap": sorted(set(ids1) & set(ids2))}


def clip_concurrency(host, port, token, clip_id, lanes=3):
    """同时发起 lanes 路片段下载，只读状态码就关闭，避免真的传完整个片段。"""
    results = []
    lock = threading.Lock()

    def worker(i):
        c = conn(host, port, timeout=20)
        try:
            c.request("GET", f"/api/clip?id={clip_id}&part=main", headers={"X-Auth-Token": token})
            r = c.getresponse()
            with lock:
                results.append({"lane": i, "code": r.status})
        except Exception as exc:  # noqa: BLE001
            with lock:
                results.append({"lane": i, "code": "000", "error": str(exc)[:60]})
        finally:
            c.close()

    ths = [threading.Thread(target=worker, args=(i,)) for i in range(lanes)]
    for t in ths:
        t.start()
    for t in ths:
        t.join()
    codes = sorted(r["code"] for r in results)
    return {"lanes": results, "codes": codes}


def live_first_byte(host, port, token, seconds=3.0):
    t0 = time.perf_counter()
    s = socket.create_connection((host, port), timeout=10)
    s.sendall((f"GET /api/live?quality=main HTTP/1.1\r\nHost: {host}:{port}\r\n"
               f"X-Auth-Token: {token}\r\nConnection: close\r\n\r\n").encode())
    s.settimeout(2.0)
    total, first = 0, None
    deadline = t0 + seconds
    try:
        while time.perf_counter() < deadline:
            try:
                chunk = s.recv(65536)
            except socket.timeout:
                continue
            if not chunk:
                break
            if first is None:
                first = round((time.perf_counter() - t0) * 1000, 1)
            total += len(chunk)
    finally:
        s.close()
    return {"first_byte_ms": first, "bytes": total, "seconds": round(time.perf_counter() - t0, 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--token-file", required=True)
    ap.add_argument("--skip-clip", action="store_true")
    ap.add_argument("--clip-id", type=int, default=2, help="用于限流验证的事件 id（需 hasClip=true）")
    args = ap.parse_args()

    token = read_token(args.token_file)
    host, port = args.host, args.port
    out = {}

    pcm = b"\x00" * 65536
    out["talk_64k"] = timed_call(host, port, "POST", "/api/talk", token, body=pcm,
                                 headers={"Content-Type": "application/octet-stream"})
    out["keep_alive"] = keep_alive_test(host, port, token)
    out["events_cursor"] = cursor_test(host, port, token)
    out["live"] = live_first_byte(host, port, token)
    if not args.skip_clip:
        out["clip_concurrency"] = clip_concurrency(host, port, token, args.clip_id, lanes=3)

    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
