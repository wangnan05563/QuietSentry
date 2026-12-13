#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""T08567 24h 长稳 CSV 分析：入库率、失败轮次、队列、RSS 与 P95。

用法：
    python tools/verify/analyze-ai-soak.py --csv docs/evidence/t08567/soak-24h.csv \
        --out docs/evidence/t08567/soak-24h-report.md
"""
import argparse
import csv
import statistics
from pathlib import Path


def load_rows(path):
    with open(path, newline="", encoding="utf-8") as handle:
        return [
            {
                "elapsed": float(row["elapsedMin"]),
                "round": int(row["round"]),
                "submitted": int(row["submitted"]),
                "stored": int(row["stored"]),
                "failed": int(row["failed"]),
                "queue": int(row["queue"]),
                "rss": float(row["rssMb"]),
                "cpu": float(row["cpuPercent"]),
                "p50": int(row["p50Ms"]),
                "p95": int(row["p95Ms"]),
            }
            for row in csv.DictReader(handle)
        ]


def percentile(values, p):
    if not values:
        return 0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int((p / 100) * len(ordered) + 0.999999) - 1))
    return ordered[index]


def analyze(rows, expected_rounds, p95_budget_ms):
    last = rows[-1]
    attempted = last["round"] * 5
    failed = attempted - last["stored"]
    failure_rate = failed / attempted if attempted else 1.0
    rss = [row["rss"] for row in rows]
    p95s = [row["p95"] for row in rows]
    queues = [row["queue"] for row in rows]
    gaps = [b["elapsed"] - a["elapsed"] for a, b in zip(rows, rows[1:])]
    # 前后各取 1/6 窗口做均值对比，避免单点抖动误判泄漏。
    window = max(1, len(rows) // 6)
    rss_head = statistics.mean(rss[:window])
    rss_tail = statistics.mean(rss[-window:])
    rss_growth = rss_tail - rss_head
    rss_growth_pct = (rss_growth / rss_head * 100) if rss_head else 0
    failed_rounds = [row for row in rows if row["failed"]]
    slow_rounds = [row for row in rows if row["p95"] > p95_budget_ms]
    completed = last["round"] >= expected_rounds
    verdict = (
        completed
        and failure_rate <= 0.01
        and max(queues) == 0
        and rss_growth_pct <= 20
        and rss[-1] - rss[0] <= 50
    )
    return {
        "rounds": last["round"],
        "expected_rounds": expected_rounds,
        "attempted": attempted,
        "stored": last["stored"],
        "failed": failed,
        "failure_rate": failure_rate,
        "queue_max": max(queues),
        "rss_min": min(rss),
        "rss_max": max(rss),
        "rss_head": rss_head,
        "rss_tail": rss_tail,
        "rss_growth": rss_growth,
        "rss_growth_pct": rss_growth_pct,
        "cpu_max": max(row["cpu"] for row in rows),
        "p50": percentile([row["p50"] for row in rows], 50),
        "p95": percentile(p95s, 95),
        "p95_max": max(p95s),
        "p95_over_budget": len(slow_rounds),
        "gap_max": max(gaps) if gaps else 0,
        "failed_rounds": failed_rounds,
        "slow_rounds": slow_rounds,
        "completed": completed,
        "verdict": verdict,
    }


def render(result, csv_path):
    lines = [
        "# T08567 24h 长稳分析",
        "",
        f"- 数据：`{csv_path}`",
        f"- 轮次：{result['rounds']}/{result['expected_rounds']}（{'完成' if result['completed'] else '未完成'}）",
        f"- 事件：{result['stored']}/{result['attempted']} 入库，失败 {result['failed']}（失败率 {result['failure_rate']:.4%}）",
        f"- 队列峰值：{result['queue_max']}",
        f"- RSS：{result['rss_min']:.1f}–{result['rss_max']:.1f}MB；前 1/6 均值 {result['rss_head']:.1f}MB，后 1/6 均值 {result['rss_tail']:.1f}MB，增长 {result['rss_growth']:+.1f}MB（{result['rss_growth_pct']:+.1f}%）",
        f"- CPU 峰值：{result['cpu_max']:.1f}%",
        f"- P50：{result['p50']}ms；P95：{result['p95']}ms；P95 最大 {result['p95_max']}ms；超 12s 轮次 {result['p95_over_budget']}",
        f"- 最大轮次间隔：{result['gap_max']:.1f} 分钟",
        f"- **判定：{'通过' if result['verdict'] else '未通过 / 未完成'}**",
        "",
        "## 失败轮次",
        "",
    ]
    if result["failed_rounds"]:
        lines += ["| 轮次 | 时刻(min) | 失败数 | 队列 | RSS(MB) |", "| --- | --- | --- | --- | --- |"]
        lines += [
            f"| {row['round']} | {row['elapsed']:.1f} | {row['failed']} | {row['queue']} | {row['rss']:.1f} |"
            for row in result["failed_rounds"]
        ]
    else:
        lines.append("无。")
    lines += ["", "## P95 超预算轮次", ""]
    if result["slow_rounds"]:
        lines += ["| 轮次 | 时刻(min) | P95(ms) |", "| --- | --- | --- |"]
        lines += [
            f"| {row['round']} | {row['elapsed']:.1f} | {row['p95']} |" for row in result["slow_rounds"]
        ]
    else:
        lines.append("无。")
    lines += [
        "",
        "## 判定口径",
        "",
        "- 完成全部 720 轮；失败率 ≤1%；队列峰值为 0；",
        "- 后 1/6 窗口 RSS 均值较前 1/6 增长 ≤20%，且首尾差值 ≤50MB；",
        "- P95 仅统计分布，超 12s 的轮次单独列出，不作为中止条件。",
        "",
    ]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--rounds", type=int, default=720)
    parser.add_argument("--p95-budget-ms", type=int, default=12000)
    args = parser.parse_args()

    rows = load_rows(args.csv)
    if not rows:
        raise SystemExit("CSV 没有数据行")
    result = analyze(rows, args.rounds, args.p95_budget_ms)
    report = render(result, args.csv)
    Path(args.out).write_text(report, encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
