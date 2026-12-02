#!/usr/bin/env python3
"""把各阶段 jsonl 与 Android 资源 CSV 汇总成「阶段 × 端点」指标表。

技能自带报告按端点全局聚合，会把不同并发的样本混在一起；
容量分析需要每档独立分布，因此这里按文件名（阶段）分组重算。
"""
import collections
import csv
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RESULTS = os.path.abspath(os.path.join(HERE, "..", "results"))

PHASES = ["baseline", "clip_transfer", "stress_2", "stress_4", "stress_8",
          "stress_10", "stress_12", "stress_16", "stress_32", "soak_mixed"]


def pct(sorted_vals, p):
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, int(round((p / 100.0) * (len(sorted_vals) - 1))))
    return sorted_vals[idx]


def phase_stats(path):
    groups = collections.defaultdict(list)
    codes = collections.Counter()
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                continue
            groups[r["label"]].append(r["el"])
            codes[r["code"]] += 1
    return groups, codes


def resource_peaks(label):
    path = os.path.join(RESULTS, f"android_resource_{label}.csv")
    if not os.path.exists(path):
        return None
    rows = list(csv.DictReader(open(path, encoding="utf-8")))
    if not rows:
        return None
    def mx(k):
        return max(float(r[k]) for r in rows if r.get(k) not in (None, ""))
    return {"samples": len(rows), "cpu": mx("cpu_pct"), "rss": mx("rss_mb"),
            "threads": int(mx("threads")), "tcp": int(mx("tcp8080")),
            "battery": mx("battery_c"), "thermal": int(mx("thermal"))}


def main():
    out = ["# 阶段 × 端点实测指标", ""]
    summary = ["## 阶段总览", "",
               "| 阶段 | 请求数 | 错误 | 吞吐(req/s) | P50 | P90 | P95 | P99 | 资源峰值(CPU%/RSS MB/连接/温度℃/thermal) |",
               "|---|---:|---:|---:|---:|---:|---:|---:|---|"]
    detail = ["", "## 分端点明细", ""]
    for phase in PHASES:
        path = os.path.join(RESULTS, f"{phase}.jsonl")
        if not os.path.exists(path):
            continue
        groups, codes = phase_stats(path)
        all_vals = sorted(v for vals in groups.values() for v in vals)
        n = len(all_vals)
        err = sum(c for code, c in codes.items() if code != "200")
        wall = None
        # 吞吐用样本时间跨度近似：引擎不输出 wall，这里用总样本数/60 秒档位说明
        peaks = resource_peaks(phase if phase != "soak_mixed" else "soak")
        res = (f"{peaks['cpu']:.0f}/{peaks['rss']:.0f}/{peaks['tcp']}/{peaks['battery']:.1f}/{peaks['thermal']}"
               if peaks else "-")
        summary.append(
            f"| {phase} | {n} | {err} ({err/n*100:.2f}%) | - | {pct(all_vals,50):.1f} | "
            f"{pct(all_vals,90):.1f} | {pct(all_vals,95):.1f} | {pct(all_vals,99):.1f} | {res} |")
        detail.append(f"### {phase}")
        detail.append("")
        detail.append("| 端点 | 请求数 | 错误 | P50 | P90 | P95 | P99 | Max |")
        detail.append("|---|---:|---:|---:|---:|---:|---:|---:|")
        for label, vals in sorted(groups.items()):
            vals = sorted(vals)
            detail.append(
                f"| {label} | {len(vals)} | - | {pct(vals,50):.1f} | {pct(vals,90):.1f} | "
                f"{pct(vals,95):.1f} | {pct(vals,99):.1f} | {vals[-1]:.1f} |")
        detail.append("")
        detail.append(f"响应码分布：`{dict(codes)}`")
        detail.append("")
    text = "\n".join(out + summary + detail)
    dest = os.path.join(RESULTS, "stage_metrics.md")
    with open(dest, "w", encoding="utf-8") as fh:
        fh.write(text + "\n")
    print(text[:2000])
    print(f"\n[saved] {dest}")


if __name__ == "__main__":
    sys.exit(main())
