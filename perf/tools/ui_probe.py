#!/usr/bin/env python3
"""设备 UI 快速探查：dump 当前界面并按行输出文本/资源 id/坐标。

为什么单独写：PowerShell 5 里内联 python -c 的引号会被 cmd 层二次解析，
带正则的脚本必然损坏；落盘脚本是唯一稳定路径。
"""
import re
import subprocess
import sys
import tempfile
import os

ADB = os.environ.get("QS_ADB", "adb")
SER = os.environ.get("QS_SERIAL", "")


def adb(*args, timeout=90):
    cmd = [ADB] + (["-s", SER] if SER else []) + list(args)
    r = subprocess.run(cmd, capture_output=True, timeout=timeout)
    return (r.stdout + r.stderr).decode("utf-8", "replace")


def dump():
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml")
    xml = adb("shell", "cat", "/sdcard/ui.xml")
    nodes = []
    for m in re.finditer(r"<node ([^>]*)/?>", xml):
        attrs = dict(re.findall(r'(\w[\w-]*)="([^"]*)"', m.group(1)))
        text = attrs.get("text") or attrs.get("content-desc") or ""
        rid = attrs.get("resource-id", "").split("/")[-1]
        bounds = attrs.get("bounds", "")
        if text.strip() or rid:
            nodes.append((text, rid, bounds, attrs.get("clickable")))
    return nodes


if __name__ == "__main__":
    for text, rid, bounds, clickable in dump():
        print(f"{text!r:60} rid={rid:32} {bounds} click={clickable}")
