# -*- coding: utf-8 -*-
"""D1 修复验证：/api/pause 服务端 Owner 角色校验（PRD FR-14 / PC-FR-08）。

用法：
    # Owner 路径：用已有 token（或先配对拿 owner token）
    python tools/verify/pause_role_check.py --base https://127.0.0.1:8443 --token <owner_token>
    # Member 路径：传 6 位配对码，先配对（已有 Owner 时必得 member）再请求暂停
    python tools/verify/pause_role_check.py --base https://127.0.0.1:8443 --code 123456

判定：
    owner  → /api/pause 必须 200，且随后 /api/status 的 paused == true（mode 变 idle 属正常状态机）
    member → /api/pause 必须 403 且 error == "owner_required"，paused 保持 false
"""
import argparse
import base64
import json
import ssl
import sys
import time
import urllib.error
import urllib.request

CTX = ssl._create_unverified_context()


def req(base, path, token=None, data=None, timeout=15):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["x-auth-token"] = token
    r = urllib.request.Request(base + path,
                               data=json.dumps(data).encode() if data is not None else None,
                               headers=headers,
                               method="POST" if data is not None else "GET")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(r, timeout=timeout, context=CTX) as resp:
            return round((time.perf_counter() - t0) * 1000), resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return round((time.perf_counter() - t0) * 1000), e.code, e.read()
    except Exception as e:
        return round((time.perf_counter() - t0) * 1000), None, str(e).encode()


def pair(base, code):
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import serialization
    key = ec.generate_private_key(ec.SECP256R1())
    pub_b64 = base64.b64encode(key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
    ms, status, body = req(base, "/api/pair", data={"publicKey": pub_b64, "code": code})
    grant = json.loads(body) if body.startswith(b"{") else {}
    return status, grant


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="https://127.0.0.1:8443")
    ap.add_argument("--token", help="已有 Owner token（owner 路径）")
    ap.add_argument("--code", help="6 位配对码（member 路径）")
    ap.add_argument("--expect", choices=["owner", "member"], required=True)
    args = ap.parse_args()

    token = args.token
    role = args.expect
    if args.code:
        status, grant = pair(args.base, args.code)
        print(f"[pair] status={status} role={grant.get('role')}", flush=True)
        if status != 200 or not grant.get("token"):
            print("[FAIL] 配对失败", flush=True)
            return 1
        token = grant["token"]
        role = grant.get("role", "")

    _, _, body = req(args.base, "/api/status", token=token)
    st = json.loads(body) if body.startswith(b"{") else {}
    mode_before, paused_before = st.get("mode"), st.get("paused")
    print(f"[before] mode={mode_before} paused={paused_before}", flush=True)

    ms, status, body = req(args.base, "/api/pause", token=token, data={})
    err = ""
    try:
        err = json.loads(body).get("error", "")
    except Exception:
        pass
    print(f"[pause] status={status} err={err!r} body={body[:80]!r} {ms}ms", flush=True)

    time.sleep(1.5)
    _, _, body = req(args.base, "/api/status", token=token)
    st = json.loads(body) if body.startswith(b"{") else {}
    mode_after, paused_after = st.get("mode"), st.get("paused")
    # 设备状态机：远程暂停后 CaptureService 停转 → mode=idle、paused=true（currentMode() 只有 guard/idle）
    print(f"[after] mode={mode_after} paused={paused_after}", flush=True)

    if args.expect == "owner":
        ok = status == 200 and paused_after is True
        print(f"[{'PASS' if ok else 'FAIL'}] owner 暂停：pause=200 且 paused=true（mode={mode_after}）", flush=True)
    else:
        ok = status == 403 and err == "owner_required" and paused_after is not True
        print(f"[{'PASS' if ok else 'FAIL'}] member 被拒：403 owner_required 且设备未暂停（paused={paused_after}）", flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
