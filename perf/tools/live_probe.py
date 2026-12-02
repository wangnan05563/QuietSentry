#!/usr/bin/env python3
"""MJPEG 直播并发探测：单路帧率/带宽、N 路并发、超限拒绝。

服务端 MAX_VIEWERS=5，且断开后 viewers 计数要等写失败或空闲超时才会递减，
因此每轮之间必须留出回收窗口，否则会把「上一轮残留」误读成本轮已满。
"""
import argparse
import json
import os
import socket
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
BOUNDARY = b"--quietsentry-frame"


def probe(host, port, token, seconds, quality="main"):
    t0 = time.perf_counter()
    s = socket.create_connection((host, port), timeout=10)
    s.sendall((
        f"GET /api/live?quality={quality} HTTP/1.1\r\nHost: {host}:{port}\r\n"
        f"X-Auth-Token: {token}\r\nConnection: close\r\n\r\n"
    ).encode())
    first_frame = None
    frames, total = 0, 0
    head = b""
    deadline = t0 + seconds
    s.settimeout(1.0)
    try:
        while time.perf_counter() < deadline:
            try:
                chunk = s.recv(256 * 1024)
            except socket.timeout:
                continue
            if not chunk:
                break
            if first_frame is None:
                head += chunk[:256]
                if b"\r\n\r\n" in chunk:
                    first_frame = round((time.perf_counter() - t0) * 1000, 1)
            total += len(chunk)
            frames += chunk.count(BOUNDARY)
            if first_frame is None and b" 429 " in head:
                break
    finally:
        s.close()
    elapsed = max(0.001, time.perf_counter() - t0)
    status = 429 if b" 429 " in head else 200
    return {
        "status": status,
        "first_frame_ms": first_frame,
        "frames": frames,
        "fps": round(frames / elapsed, 2),
        "bytes": total,
        "mbps": round(total * 8 / 1e6 / elapsed, 2),
        "elapsed_s": round(elapsed, 2),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--token-file", required=True)
    ap.add_argument("--lanes", type=int, default=5)
    ap.add_argument("--seconds", type=float, default=10.0)
    ap.add_argument("--transition-wait", type=float, default=5.0)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "results", "live_probe.json"))
    args = ap.parse_args()

    token = open(args.token_file, encoding="utf-8").read().strip()
    out = {"single": probe(args.host, args.port, token, args.seconds)}
    time.sleep(args.transition_wait)

    lanes = []

    def worker(i):
        lanes.append({"lane": i, **probe(args.host, args.port, token, args.seconds)})

    ths = [threading.Thread(target=worker, args=(i,)) for i in range(args.lanes)]
    for t in ths:
        t.start()
    # 等全部建立后再打一路超出上限的连接
    time.sleep(1.2)
    overflow = probe(args.host, args.port, token, seconds=2.0)
    for t in ths:
        t.join()
    out["lanes"] = sorted(lanes, key=lambda x: x["lane"])
    out["overflow"] = overflow
    out["ok_lanes"] = sum(1 for x in lanes if x["status"] == 200)
    out["rejected_lanes"] = sum(1 for x in lanes if x["status"] == 429)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"[saved] {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
