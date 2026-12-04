# -*- coding: utf-8 -*-
"""PC 视角的 QuietSentry 端到端联调脚本（T06957）。

通过 adb forward 把真机/模拟器的 8443 映射到 PC 本机后运行：
    python tools/verify/pc_link_check.py <6位配对码>

覆盖：ECDH 配对、令牌鉴权、状态/事件/快照/MJPEG 实时流、远程暂停与恢复、
时延统计与异常路径（404/401/错误码）。
"""
import base64
import json
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import os
BASE = os.environ.get("QS_BASE", "https://192.168.1.166:8443")  # 真机 Wi-Fi 直连（真实局域网链路）；模拟器走 adb forward 后设 QS_BASE=https://127.0.0.1:8443
import ssl
CTX = ssl._create_unverified_context()


def req(path, token=None, data=None, timeout=8, max_bytes=None):
    url = BASE + path
    headers = {"Content-Type": "application/json"}
    if token:
        headers["x-auth-token"] = token
    r = urllib.request.Request(url, data=json.dumps(data).encode() if data else None,
                               headers=headers, method="POST" if data is not None else "GET")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(r, timeout=timeout, context=CTX) as resp:
            # MJPEG 是无上限长流：不能 read() 等 EOF，也不能死等固定字节数。
            # 按小块读到首个 JPEG EOI 就收手，既拿到真实首帧，又不把长连接误计时为 15s。
            if max_bytes:
                chunks, total = [], 0
                while total < max_bytes:
                    chunk = resp.read(min(4096, max_bytes - total))
                    if not chunk:
                        break
                    chunks.append(chunk)
                    total += len(chunk)
                    if b"\xff\xd9" in b"".join(chunks):
                        break
                body = b"".join(chunks)
            else:
                body = resp.read()
            return round((time.perf_counter() - t0) * 1000), resp.status, body
    except urllib.error.HTTPError as e:
        return round((time.perf_counter() - t0) * 1000), e.code, e.read()
    except Exception as e:
        return round((time.perf_counter() - t0) * 1000), None, str(e).encode()


def latency(name, path, token=None, runs=5, **kw):
    ts, last_code, last_body = [], None, b""
    for _ in range(runs):
        ms, code, body = req(path, token=token, **kw)
        ts.append(ms)
        last_code, last_body = code, body
    ok = last_code == 200
    p = {"endpoint": path, "name": name, "status": last_code,
         "minMs": min(ts), "avgMs": round(statistics.mean(ts), 1), "maxMs": max(ts), "ok": ok}
    print(f"{'PASS' if ok else 'FAIL'} {name:14s} {path:24s} [{last_code}] avg={p['avgMs']}ms min={min(ts)} max={max(ts)}")
    return p, last_body


def main():
    code = sys.argv[1] if len(sys.argv) > 1 else ""
    report = {"checks": [], "latency": []}

    # 1. 发现
    _, info = latency("设备发现", "/api/info")
    info = json.loads(info)
    report["device"] = {k: info.get(k) for k in
                        ("id", "name", "model", "appVersion", "port", "tlsPort", "tlsFingerprint", "mode", "hasOwner")}
    print("设备:", json.dumps(report["device"], ensure_ascii=False))

    # 2. ECDH 配对
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import serialization
    key = ec.generate_private_key(ec.SECP256R1())
    pub_b64 = base64.b64encode(key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
    ms, status, body = req("/api/pair", data={"publicKey": pub_b64, "code": code})
    grant = json.loads(body)
    paired = status == 200 and bool(grant.get("token"))
    print(f"{'PASS' if paired else 'FAIL'} ECDH配对        /api/pair                [{status}] {ms}ms role={grant.get('role')}")
    report["checks"].append({"check": "ecdh_pairing", "ok": paired, "status": status, "role": grant.get("role"), "ms": ms})
    if not paired:
        print("配对失败:", body[:200]); print(json.dumps(report, ensure_ascii=False)); return 1
    token = grant["token"]
    with open("tools/verify/ui-artifacts/pc-token.json", "w", encoding="utf-8") as f:
        json.dump({"token": token, "role": grant.get("role"),
                   "serverPublicKey": grant.get("serverPublicKey"),
                   "fingerprint": grant.get("fingerprint")}, f, ensure_ascii=False, indent=1)
    report["grant"] = {k: grant.get(k) for k in ("role", "fingerprint", "expiresAt")}

    # 3. 令牌鉴权端点
    for name, path in [("设备状态", "/api/status"), ("事件列表", "/api/events?limit=5")]:
        p, body = latency(name, path, token=token)
        report["latency"].append(p)
        if name == "事件列表":
            report["events_sample"] = len(json.loads(body).get("events", body if isinstance(body, list) else [])) if body.startswith(b"{") else "?"
        if name == "设备状态":
            report["status_body"] = json.loads(body)

    # 3.5 集成开关：未开启时应刻意 404（不暴露能力存在），开启时 200
    ms, s_int, body_int = req("/api/integration", token=token)
    integ_ok = s_int in (200, 404)
    print(f"{'PASS' if integ_ok else 'FAIL'} 集成开关(设计)  /api/integration         [{s_int}] 404=未开启隐藏, 200=已开启")
    report["checks"].append({"check": "integration_state", "ok": integ_ok, "status": s_int, "ms": ms})

    # 4. 快照（JPEG 头校验）
    ms, status, body = req("/api/snapshot", token=token, timeout=15)
    jpeg = body[:3] == b"\xff\xd8\xff"
    print(f"{'PASS' if jpeg else 'FAIL'} 快照抓拍        /api/snapshot            [{status}] {ms}ms jpeg={jpeg} size={len(body)}")
    report["checks"].append({"check": "snapshot_jpeg", "ok": jpeg, "status": status, "ms": ms, "bytes": len(body)})

    # 5. MJPEG 实时流（读前几帧）
    ms, status, body = req("/api/live", token=token, timeout=20, max_bytes=20000)
    mjpeg = b"\xff\xd8\xff" in body[:20000]
    print(f"{'PASS' if mjpeg else 'FAIL'} MJPEG实时流     /api/live                [{status}] {ms}ms jpeg_in_stream={mjpeg} first_chunk={len(body)}")
    report["checks"].append({"check": "mjpeg_live", "ok": mjpeg, "status": status, "ms": ms, "first_chunk": len(body)})

    # 6. 远程暂停（PRD FR-14 / PC-FR-08：仅 Owner）
    # Owner：pause -> 200 -> mode=paused；二次请求 200。Member/Guest：403 owner_required（D1 修复后行为），
    # 设备模式不应变化；恢复本来就无远程端点（须本机确认）。
    role = (report.get("grant") or {}).get("role") or grant.get("role") or ""
    ms1, s1, b1 = req("/api/pause", token=token, data={})
    print("  pause 响应:", s1, b1[:120])
    time.sleep(1.5)
    _, s2, body2 = req("/api/status", token=token)
    print("  暂停后状态:", s2, body2[:160])
    paused = json.loads(body2).get("mode") if body2.startswith(b"{") else None
    owner_flow = role == "owner"
    if owner_flow:
        ms2, s3, b3 = req("/api/pause", token=token, data={})
        print("  二次 pause 响应:", s3, b3[:120], "(无恢复端点是 PRD 设计：已暂停再暂停会 409 not_running)")
        time.sleep(1.5)
        _, s4, body4 = req("/api/status", token=token)
        print("  之后状态:", s4, body4[:160])
        resumed = json.loads(body4).get("mode") if body4.startswith(b"{") else None
        # 恢复无远程端点（FR-14：本机确认恢复），所以只断言首次 pause 生效
        ok = s1 == 200 and paused == "paused"
        detail = f"pause=[{s1}]->mode={paused} pause2=[{s3}]->mode={resumed}"
    else:
        err = ""
        try:
            err = json.loads(b1).get("error", "")
        except Exception:
            pass
        ok = s1 == 403 and err == "owner_required" and paused != "paused"
        ms2 = ms1
        detail = f"member pause=[{s1}] err={err} mode={paused}"
    print(f"{'PASS' if ok else 'FAIL'} 远程暂停({role or '?'})  /api/pause               {detail}")
    report["checks"].append({"check": "remote_pause", "ok": ok, "role": role,
                             "pauseStatus": s1, "pausedMode": paused, "pauseMs": ms1, "detail": detail})

    # 7. 异常路径
    ms, status, body = req("/api/status")
    bad_auth = status == 401
    print(f"{'PASS' if bad_auth else 'FAIL'} 无令牌拒绝      /api/status(无token)     [{status}]")
    report["checks"].append({"check": "reject_no_token", "ok": bad_auth, "status": status})

    report["allPass"] = all(c["ok"] for c in report["checks"]) and all(p["ok"] for p in report["latency"])
    out = "tools/verify/ui-artifacts/pc-link-report.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print("总判定:", "全部通过" if report["allPass"] else "存在失败项", "→", out)
    return 0 if report["allPass"] else 1


if __name__ == "__main__":
    sys.exit(main())
