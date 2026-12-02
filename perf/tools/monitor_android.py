#!/usr/bin/env python3
"""Android 设备端资源采样 sidecar：按固定间隔记录被测进程与设备温度。

为什么不用 monitor_sut.py：目标进程在真机上，Windows 侧看不到它的 RSS/CPU。
这里通过 adb 读 /proc 与电池/热服务，输出与通用 sidecar 同构的 CSV，
让报告能区分「服务逻辑瓶颈」与「手机资源饱和」。
"""
import argparse
import csv
import os
import re
import subprocess
import sys
import time

ADB = os.environ.get("QS_ADB", "adb")
SER = os.environ.get("QS_SERIAL", "")
PKG = os.environ.get("QS_PKG", "com.quietsentry.app")
PORT_HEX = 0x1F90  # 8080


def adb(*args, timeout=30):
    cmd = [ADB] + (["-s", SER] if SER else []) + list(args)
    r = subprocess.run(cmd, capture_output=True, timeout=timeout)
    return (r.stdout + r.stderr).decode("utf-8", "replace")


def pid_of():
    m = re.search(r"(\d+)", adb("shell", "pidof", PKG))
    return int(m.group(1)) if m else 0


def proc_sample(pid):
    """返回 (utime_ticks, stime_ticks, rss_kb, threads)；进程刚好退出时返回 None。"""
    stat = adb("shell", "cat", f"/proc/{pid}/stat")
    tail = stat[stat.rfind(")") + 1:].split()
    if len(tail) < 18:
        return None
    utime, stime = int(tail[11]), int(tail[12])
    threads = int(tail[17])
    status = adb("shell", "cat", f"/proc/{pid}/status")
    m = re.search(r"VmRSS:\s+(\d+) kB", status)
    rss = int(m.group(1)) if m else 0
    return utime, stime, rss, threads


def port_conns():
    out = adb("shell", "cat", "/proc/net/tcp6")
    total = 0
    for line in out.splitlines()[1:]:
        cols = line.split()
        if len(cols) < 4:
            continue
        local = cols[1]
        try:
            port = int(local.split(":")[1], 16)
        except (IndexError, ValueError):
            continue
        if port == PORT_HEX:
            total += 1
    return total


def battery_temp():
    m = re.search(r"temperature:\s*(\d+)", adb("shell", "dumpsys", "battery"))
    return int(m.group(1)) / 10.0 if m else -1.0


def thermal_status():
    m = re.search(r"Thermal Status:\s*(\d+)", adb("shell", "dumpsys", "thermalservice"))
    return int(m.group(1)) if m else -1


def cpu_percent(prev, cur, elapsed):
    if not prev or elapsed <= 0:
        return 0.0
    ticks = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
    delta = (cur[0] + cur[1]) - (prev[0] + prev[1])
    # 归一化到单核百分比，与 top/ps 口径一致（可超过 100%）
    return round(delta / ticks / elapsed * 100.0, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", required=True, help="阶段名，用于输出文件名")
    ap.add_argument("--duration", type=int, default=60, help="采样总时长（秒）")
    ap.add_argument("--interval", type=float, default=2.0)
    ap.add_argument("--out-dir", default=os.path.join(os.path.dirname(__file__), "..", "results"))
    args = ap.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    path = os.path.abspath(os.path.join(args.out_dir, f"android_resource_{args.label}.csv"))
    fields = ["ts", "pid", "cpu_pct", "rss_mb", "threads", "tcp8080", "battery_c", "thermal", "alive"]
    prev, prev_t = None, None
    start = time.time()
    rows = []
    # 逐行追加而不是每轮重写整表：4 小时 soak 会产生数千条样本，
    # 每次重写会让采样自身的 IO 随样本数线性增长，最终扭曲温度/CPU 曲线。
    fh = open(path, "w", encoding="utf-8", newline="")
    writer = csv.DictWriter(fh, fieldnames=fields)
    writer.writeheader()
    while time.time() - start < args.duration:
        ts = round(time.time() - start, 1)
        pid = pid_of()
        if pid:
            cur = proc_sample(pid)
            now = time.time()
            if cur is None:
                row = {"ts": ts, "pid": pid, "cpu_pct": 0, "rss_mb": 0, "threads": 0,
                       "tcp8080": 0, "battery_c": -1, "thermal": -1, "alive": 0}
                prev, prev_t = None, None
                rows.append(row)
                time.sleep(args.interval)
                continue
            row = {
                "ts": ts, "pid": pid,
                "cpu_pct": cpu_percent(prev, cur, now - prev_t if prev_t else 0),
                "rss_mb": round(cur[2] / 1024.0, 1),
                "threads": cur[3],
                "tcp8080": port_conns(),
                "battery_c": battery_temp(),
                "thermal": thermal_status(),
                "alive": 1,
            }
            prev, prev_t = cur, now
        else:
            row = {"ts": ts, "pid": 0, "cpu_pct": 0, "rss_mb": 0, "threads": 0,
                   "tcp8080": 0, "battery_c": -1, "thermal": -1, "alive": 0}
            prev, prev_t = None, None
        rows.append(row)
        writer.writerow(row)
        fh.flush()
        time.sleep(args.interval)

    fh.close()

    peaks = {
        "cpu_pct": max((r["cpu_pct"] for r in rows), default=0),
        "rss_mb": max((r["rss_mb"] for r in rows), default=0),
        "threads": max((r["threads"] for r in rows), default=0),
        "tcp8080": max((r["tcp8080"] for r in rows), default=0),
        "battery_c": max((r["battery_c"] for r in rows), default=0),
        "thermal": max((r["thermal"] for r in rows), default=0),
    }
    print(f"[android-monitor] {args.label}: samples={len(rows)} peaks={peaks} -> {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
