#!/usr/bin/env python3
"""发布前性能门禁：用本次基线判定一次压测是否回退。

为什么是脚本而不是文档：门禁必须能被 CI/发布脚本直接调用并以退出码表达结果，
否则“性能不许回退”只会停留在评审意见里。

默认阈值取自本次实测基线（stress_8：P95 119 ms、0 错误），留出约 25% 余量。
"""
import argparse
import collections
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def pct(vals, p):
    if not vals:
        return 0.0
    idx = min(len(vals) - 1, int(round((p / 100.0) * (len(vals) - 1))))
    return vals[idx]


def main():
    ap = argparse.ArgumentParser(description="QuietSentry 性能回归门禁")
    ap.add_argument("--jsonl", default=os.path.join(HERE, "..", "results", "stress_8.jsonl"))
    ap.add_argument("--p95-ms", type=float, default=150.0, help="健康样本 P95 上限")
    ap.add_argument("--max-error-pct", type=float, default=0.5,
                    help="非预期错误率上限，单位百分比")
    ap.add_argument("--allow-codes", default="401,403,404,409,429",
                    help="业务预期内的响应码，不计入错误")
    args = ap.parse_args()

    path = os.path.abspath(args.jsonl)
    if not os.path.exists(path):
        print(f"GATE FAIL: 样本不存在 {path}")
        return 2
    allowed = {c.strip() for c in args.allow_codes.split(",") if c.strip()}
    rows = [json.loads(line) for line in open(path, encoding="utf-8")]
    total = len(rows)
    if total == 0:
        print("GATE FAIL: 样本为空")
        return 2

    codes = collections.Counter(r["code"] for r in rows)
    healthy = sorted(r["el"] for r in rows if r["code"] == "200")
    unexpected = sum(c for code, c in codes.items() if code != "200" and code not in allowed)
    err_pct = unexpected / total * 100.0
    p95 = pct(healthy, 95)

    print(f"sample={path}")
    print(f"total={total} codes={dict(codes)}")
    print(f"healthy={len(healthy)} p50={pct(healthy,50):.1f} p95={p95:.1f} "
          f"p99={pct(healthy,99):.1f}")
    print(f"unexpected_errors={unexpected} ({err_pct:.2f}%)  "
          f"thresholds: p95<={args.p95_ms}ms, error<={args.max_error_pct}%")

    failures = []
    if p95 > args.p95_ms:
        failures.append(f"P95 {p95:.1f}ms > {args.p95_ms}ms")
    if err_pct > args.max_error_pct:
        failures.append(f"错误率 {err_pct:.2f}% > {args.max_error_pct}%")
    if failures:
        print("GATE FAIL: " + "; ".join(failures))
        return 1
    print("GATE PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
