#!/usr/bin/env python3
"""收尾状态机验证：远程暂停（/api/pause）与观看端离开（/api/leave）。

这两步会改变设备状态且不可远程撤销（暂停必须由摄像头端本机确认恢复；
离开会撤销当前令牌），因此放在全部容量测试之后执行。
"""
import argparse
import json
import os
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def call(base, method, path, token=None, body=None, timeout=15):
    req = urllib.request.Request(base.rstrip("/") + path, data=body, method=method)
    if token:
        req.add_header("X-Auth-Token", token)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return {"code": resp.status, "ms": round((time.perf_counter() - t0) * 1000, 1),
                    "body": raw[:200].decode("utf-8", "replace")}
    except urllib.error.HTTPError as e:
        raw = e.read()
        return {"code": e.code, "ms": round((time.perf_counter() - t0) * 1000, 1),
                "body": raw[:200].decode("utf-8", "replace")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--token-file", required=True)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "results", "final_state.json"))
    args = ap.parse_args()

    token = open(args.token_file, encoding="utf-8").read().strip()
    out = {}

    out["pause"] = call(args.base, "POST", "/api/pause", token, body=b"")
    time.sleep(2)
    st = call(args.base, "GET", "/api/status", token)
    out["status_after_pause"] = st
    try:
        paused = json.loads(st["body"]).get("paused")
    except (json.JSONDecodeError, KeyError):
        paused = None
    out["paused_flag"] = paused

    # 暂停会保留前台服务与局域网宿主，因此服务端应继续可达
    out["info_after_pause"] = call(args.base, "GET", "/api/info")

    out["leave"] = call(args.base, "POST", "/api/leave", token, body=b"")
    time.sleep(1)
    # 令牌已撤销，后续请求必须 401
    out["status_after_leave"] = call(args.base, "GET", "/api/status", token)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    for k, v in out.items():
        print(f"{k:22} {json.dumps(v, ensure_ascii=False)}")
    print(f"[saved] {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
