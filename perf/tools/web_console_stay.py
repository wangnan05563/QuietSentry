#!/usr/bin/env python3
"""Web 控制台长时间停留验证：模拟浏览器 10 分钟轮询 + keep-alive 连接复用检查。

页面行为（见 /web 内联脚本）：每 3 秒 GET /api/integration，每 5 秒取 /api/snapshot。
本脚本用 requests.Session 复刻，并每 60 秒用 http.client 在同一 TCP 连接上连发 3 个请求，
确认服务端 keep-alive 真正生效（http.client 不会自动重连，连接被关会直接抛异常）。
"""
import argparse
import base64
import http.client
import json
import statistics
import time

import requests


def keepalive_probe(host, port, auth_header):
    """同一连接连发 3 个请求：任一环节被服务端关连接都会抛异常。"""
    conn = http.client.HTTPConnection(host, port, timeout=10)
    codes = []
    try:
        for _ in range(3):
            conn.request("GET", "/api/integration", headers={"Authorization": auth_header})
            resp = conn.getresponse()
            resp.read()
            codes.append(resp.status)
        return {"ok": True, "codes": codes}
    except Exception as exc:  # noqa: BLE001 - 需要把断连原因原样带回报告
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}", "codes": codes}
    finally:
        conn.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--user", default="admin")
    ap.add_argument("--password", required=True)
    ap.add_argument("--duration", type=float, default=600.0)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    host = args.base.split("://", 1)[1].split(":")[0]
    port = int(args.base.rsplit(":", 1)[1])
    auth_header = "Basic " + base64.b64encode(f"{args.user}:{args.password}".encode()).decode()

    session = requests.Session()
    session.auth = (args.user, args.password)
    stats = {"state": [], "snapshot": [], "errors": [], "keepalive": []}
    started = time.time()
    next_state = started
    next_shot = started
    next_probe = started
    next_log = started + 60

    while time.time() - started < args.duration:
        now = time.time()
        if now >= next_state:
            t0 = time.perf_counter()
            try:
                resp = session.get(args.base + "/api/integration", timeout=15)
                stats["state"].append((resp.status_code, (time.perf_counter() - t0) * 1000))
            except Exception as exc:  # noqa: BLE001
                stats["errors"].append(f"state {type(exc).__name__}: {exc}")
            next_state = now + 3
        if now >= next_shot:
            t0 = time.perf_counter()
            try:
                resp = session.get(args.base + "/api/snapshot?quality=sub", timeout=15)
                stats["snapshot"].append((resp.status_code, (time.perf_counter() - t0) * 1000))
            except Exception as exc:  # noqa: BLE001
                stats["errors"].append(f"snapshot {type(exc).__name__}: {exc}")
            next_shot = now + 5
        if now >= next_probe:
            stats["keepalive"].append(keepalive_probe(host, port, auth_header))
            next_probe = now + 60
        if now >= next_log:
            elapsed = now - started
            print(f"[{elapsed:.0f}s] state={len(stats['state'])} snapshot={len(stats['snapshot'])} "
                  f"errors={len(stats['errors'])}", flush=True)
            next_log = now + 60
        time.sleep(0.2)

    def summarize(pairs):
        if not pairs:
            return {}
        codes = {}
        for code, _ in pairs:
            codes[str(code)] = codes.get(str(code), 0) + 1
        latencies = sorted(ms for _, ms in pairs)
        return {
            "count": len(pairs),
            "codes": codes,
            "p50_ms": round(statistics.median(latencies), 1),
            "p95_ms": round(latencies[int(len(latencies) * 0.95) - 1], 1),
            "max_ms": round(latencies[-1], 1),
        }

    result = {
        "duration_s": round(time.time() - started, 1),
        "state": summarize(stats["state"]),
        "snapshot": summarize(stats["snapshot"]),
        "errors": stats["errors"][:10],
        "error_count": len(stats["errors"]),
        "keepalive_probes": stats["keepalive"],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
