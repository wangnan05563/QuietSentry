#!/usr/bin/env python3
"""设备配对的命令行入口：生成 EC P-256 客户端密钥并兑换配对令牌。

为什么不在压测脚本里内联：配对码是一次性且 5 分钟过期的运行期凭据，
把它和「测什么、打多大压力」分开，才能在令牌过期后重新配对而不改压测配置。
"""
import argparse
import base64
import json
import os
import sys
import urllib.request

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--code", required=True)
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", ".secrets", "grant.json"))
    args = parser.parse_args()

    key = ec.generate_private_key(ec.SECP256R1())
    pub = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    body = json.dumps({
        "publicKey": base64.b64encode(pub).decode(),
        "code": args.code,
    }).encode()
    req = urllib.request.Request(
        args.base_url.rstrip("/") + "/api/pair",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        grant = json.loads(resp.read().decode())

    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({
            "token": grant["token"],
            "role": grant["role"],
            "fingerprint": grant["fingerprint"],
            "expiresAt": grant.get("expiresAt", 0),
            "privateKeyPem": key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ).decode(),
        }, fh, ensure_ascii=False, indent=2)
    print(f"paired role={grant['role']} fingerprint={grant['fingerprint']} token_saved={out}")


if __name__ == "__main__":
    sys.exit(main())
