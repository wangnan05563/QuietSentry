#!/usr/bin/env python3
"""soak 样本分段分析：把「系统杀进程期间」的连接失败与健康期延迟分开统计。

引擎不记录样本时间戳，因此只能按响应码切分：
- 200 样本代表健康期；
- 000 代表服务不可达（本次对应系统杀进程后的空窗）。
把 000 混进延迟百分位会把「完全不可用」误读成「慢」。
"""
import collections
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.abspath(os.path.join(HERE, "..", "results", "soak_mixed.jsonl"))


def pct(vals, p):
    if not vals:
        return 0.0
    idx = min(len(vals) - 1, int(round((p / 100.0) * (len(vals) - 1))))
    return vals[idx]


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else PATH
    rows = [json.loads(line) for line in open(path, encoding="utf-8")]
    codes = collections.Counter(r["code"] for r in rows)
    ok = sorted(r["el"] for r in rows if r["code"] == "200")
    bad = sorted(r["el"] for r in rows if r["code"] != "200")
    print(f"total={len(rows)} codes={dict(codes)}")
    if ok:
        print(f"healthy n={len(ok)} p50={pct(ok,50):.1f} p90={pct(ok,90):.1f} "
              f"p95={pct(ok,95):.1f} p99={pct(ok,99):.1f} max={ok[-1]:.1f}")
    if bad:
        print(f"unreachable n={len(bad)} p50={pct(bad,50):.1f} p95={pct(bad,95):.1f} max={bad[-1]:.1f}")
    groups = collections.defaultdict(list)
    for r in rows:
        if r["code"] == "200":
            groups[r["label"]].append(r["el"])
    for label, vals in sorted(groups.items()):
        vals.sort()
        print(f"  {label:10} n={len(vals):>6} p50={pct(vals,50):7.1f} p95={pct(vals,95):7.1f} p99={pct(vals,99):7.1f}")


if __name__ == "__main__":
    main()
