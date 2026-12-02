#!/usr/bin/env python3
"""把资源曲线按 30 分钟窗口汇总，用于判断内存/连接/温度是否存在长期漂移。

单看峰值无法区分「稳定高水位」与「持续增长」，按窗口看均值与极值才能定位泄漏。
"""
import csv
import os
import statistics as st
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT = os.path.abspath(os.path.join(HERE, "..", "results", "android_resource_soak.csv"))


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT
    rows = list(csv.DictReader(open(path, encoding="utf-8")))
    print(f"samples={len(rows)} span={rows[-1]['ts']}s")
    buckets = {}
    for r in rows:
        buckets.setdefault(int(float(r["ts"]) // 1800), []).append(r)
    for b in sorted(buckets):
        rs = buckets[b]
        alive = [x for x in rs if x["alive"] == "1"]
        if not alive:
            print(f"{b*30:>4}min n={len(rs):>4} 进程不在")
            continue
        def f(k):
            return [float(x[k]) for x in alive]
        cpu, rss, tcp = f("cpu_pct"), f("rss_mb"), f("tcp8080")
        th, bt, tm = f("threads"), f("battery_c"), f("thermal")
        print(f"{b*30:>4}min n={len(rs):>4} cpu={st.mean(cpu):6.1f} "
              f"rss={st.mean(rss):6.1f}[{min(rss):.0f}-{max(rss):.0f}] "
              f"tcp={st.mean(tcp):7.0f} thr={st.mean(th):4.0f} "
              f"bat={st.mean(bt):4.1f} thermal_max={max(tm):.0f} alive={len(alive)}/{len(rs)}")


if __name__ == "__main__":
    main()
