"""验证 PC 控制台的静默启动与启动过渡动画（T06948）。

检查项：
1. exe 的 PE 子系统必须是 GUI（2），否则 Windows 会给进程挂常驻控制台窗口；
2. 启动过程中该进程不得拥有 ConsoleWindowClass / PseudoConsoleWindow 之类的可见窗口；
3. 窗口出现后早期应看到深色的启动过渡层（四角不闪白），随后过渡到主界面；
4. 关闭主窗口后进程仍存活（驻留托盘），随后由脚本结束进程。

截图取窗口所在的屏幕矩形：WebView2 走 GPU 合成，PrintWindow 只能拿到上一次提交的
静态帧，反映不了过渡过程；屏幕截图才是用户真实看到的画面。

用法：
    python tools/verify/pc_startup_check.py --exe <exe 路径> --out tools/verify/ui-artifacts

产物：pc-startup-splash.png、pc-startup-fade.png、pc-startup-main.png、pc-startup-report.json
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import struct
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

from PIL import Image, ImageChops, ImageGrab, ImageStat

DEFAULT_EXE = Path(r"D:\UserData\Data_build\quietsentry-console\target\release\quietsentry-console.exe")
CONSOLE_CLASSES = {"ConsoleWindowClass", "PseudoConsoleWindow"}
WM_CLOSE = 0x0010
HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_SHOWWINDOW = 0x0040
WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.GetForegroundWindow.restype = wintypes.HWND
user32.SetFocus.argtypes = [wintypes.HWND]
user32.keybd_event.argtypes = [wintypes.BYTE, wintypes.BYTE, wintypes.DWORD, wintypes.ULONG]
VK_MENU = 0x12
user32.SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
def enable_dpi_awareness() -> None:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def pe_subsystem(exe: Path) -> int:
    with exe.open("rb") as handle:
        head = handle.read(1024)
    pe_offset = struct.unpack_from("<I", head, 0x3C)[0]
    return struct.unpack_from("<H", head, pe_offset + 24 + 68)[0]


def visible_windows(pid: int) -> list[dict]:
    found: list[dict] = []

    @WNDENUMPROC
    def collect(hwnd, _lparam):  # noqa: ANN001
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value != pid or not user32.IsWindowVisible(hwnd):
            return True
        title_length = user32.GetWindowTextLengthW(hwnd)
        title = ctypes.create_unicode_buffer(title_length + 1)
        user32.GetWindowTextW(hwnd, title, title_length + 1)
        class_name = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, class_name, 256)
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        found.append(
            {
                "hwnd": int(hwnd),
                "title": title.value,
                "class": class_name.value,
                "rect": [rect.left, rect.top, rect.right, rect.bottom],
                "width": rect.right - rect.left,
                "height": rect.bottom - rect.top,
            }
        )
        return True

    user32.EnumWindows(collect, 0)
    return found


def main_window(pid: int, min_width: int = 480, min_height: int = 320) -> dict | None:
    candidates = [
        item
        for item in visible_windows(pid)
        if item["class"] not in CONSOLE_CLASSES and item["width"] >= min_width and item["height"] >= min_height
    ]
    return candidates[0] if candidates else None


def console_windows(pid: int) -> list[dict]:
    return [item for item in visible_windows(pid) if item["class"] in CONSOLE_CLASSES]


def frame_stats(image: Image.Image) -> dict:
    gray = image.convert("L")
    return {
        "brightness": round(ImageStat.Stat(gray).mean[0], 2),
        "contrast": round(ImageStat.Stat(gray).stddev[0], 2),
    }


def corner_rgb(image: Image.Image) -> list[int]:
    width, height = image.size
    patch = 12
    corners = Image.new("RGB", (patch * 2, patch * 2))
    corners.paste(image.crop((0, 0, patch, patch)), (0, 0))
    corners.paste(image.crop((width - patch, 0, width, patch)), (patch, 0))
    corners.paste(image.crop((0, height - patch, patch, height)), (0, patch))
    corners.paste(image.crop((width - patch, height - patch, width, height)), (patch, patch))
    return [round(value) for value in ImageStat.Stat(corners).mean]


def frame_delta(first: Image.Image, second: Image.Image) -> float:
    if first.size != second.size:
        second = second.resize(first.size)
    diff = ImageChops.difference(first.convert("RGB"), second.convert("RGB"))
    return round(sum(ImageStat.Stat(diff).mean) / 3, 2)


def wait_for(predicate, timeout_s: float, interval_s: float = 0.03):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(interval_s)
    return None


def read_boot_metric() -> dict | None:
    path = Path(os.environ.get("APPDATA", "")) / "com.quietsentry.console" / "boot-metric.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="QuietSentry PC 启动静默与过渡动画验证")
    parser.add_argument("--exe", default=str(DEFAULT_EXE))
    parser.add_argument("--out", default=str(Path(__file__).resolve().parent / "ui-artifacts"))
    parser.add_argument("--timeout", type=float, default=25.0)
    args = parser.parse_args()

    sys.stdout.reconfigure(encoding="utf-8")
    enable_dpi_awareness()

    exe = Path(args.exe)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    if not exe.exists():
        print(f"[FAIL] 找不到 exe：{exe}")
        return 1

    metric_path = Path(os.environ.get("APPDATA", "")) / "com.quietsentry.console" / "boot-metric.json"
    metric_path.unlink(missing_ok=True)

    report: dict = {
        "exe": str(exe),
        "exeMtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(exe.stat().st_mtime)),
        "peSubsystem": pe_subsystem(exe),
        "peSubsystemName": {2: "GUI", 3: "CONSOLE"}.get(pe_subsystem(exe), "UNKNOWN"),
        "checks": {},
        "frames": [],
        "windows": {},
    }

    process = subprocess.Popen([str(exe)], cwd=str(exe.parent))
    started = time.time()
    try:
        window = wait_for(lambda: main_window(process.pid), args.timeout)
        if window is None:
            report["error"] = "窗口在超时时间内没有出现"
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 1

        window_seen = time.time() - started
        report["windowSeenMs"] = round(window_seen * 1000)
        report["windows"]["main"] = window

        # 置前：前台窗口才会正常合成，rAF 也不会被系统节流。
        # SetForegroundWindow 受前台锁限制，先按一下 Alt 再调用才能稳定抢到前台。
        user32.ShowWindow(window["hwnd"], 9)
        user32.SetWindowPos(window["hwnd"], HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
        user32.keybd_event(VK_MENU, 0, 0, 0)
        user32.SetForegroundWindow(window["hwnd"])
        user32.keybd_event(VK_MENU, 0, 2, 0)
        user32.SetFocus(window["hwnd"])
        user32.SetWindowPos(window["hwnd"], HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
        report["foreground"] = user32.GetForegroundWindow() == window["hwnd"]

        grab_at = [0.05, 0.20, 0.35, 0.50, 0.75, 1.00, 1.50, 2.50]
        frames: dict[float, Image.Image] = {}
        origin = time.time()
        console_seen: list[dict] = []
        for offset in grab_at:
            while (time.time() - origin) < offset:
                console_seen.extend(console_windows(process.pid))
                time.sleep(0.02)
            live = main_window(process.pid) or window
            try:
                # 直接截屏幕上窗口所在的矩形：WebView2 是 GPU 合成，PrintWindow 拿到的是
                # 上一次提交的静态帧，无法反映过渡动画；屏幕截图才是用户真实看到的画面。
                image = ImageGrab.grab(bbox=tuple(live["rect"]), all_screens=True)
            except OSError as error:
                report["frames"].append({"offsetMs": round(offset * 1000), "error": str(error)})
                continue
            frames[offset] = image
            stats = frame_stats(image)
            stats["offsetMs"] = round(offset * 1000)
            stats["cornerRgb"] = corner_rgb(image)
            report["frames"].append(stats)

        if 2.50 not in frames:
            report["error"] = "没能按时抓到主界面帧"
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 1

        # 过渡层帧：有内容（对比度）且整体深色、四角不白；取最早命中的一帧。
        # 四角阈值 64：Win11 圆角会透出桌面像素、深灰标题栏也计入角落，
        # 48 太严（实测 splash 四角 [50,54,58] 被误杀）；防白闪的意图由白帧度量单独覆盖。
        splash_offset = next(
            (
                frame["offsetMs"]
                for frame in report["frames"]
                if frame.get("contrast", 0) >= 6.0
                and frame.get("brightness", 99) <= 60
                and max(frame.get("cornerRgb", [255])) <= 64
            ),
            None,
        )
        main_frame = frames[2.50]
        main_frame.save(out_dir / "pc-startup-main.png")

        if splash_offset is not None:
            splash = frames[splash_offset / 1000]
            splash.save(out_dir / "pc-startup-splash.png")
            later = [frames[offset] for offset in grab_at if offset * 1000 > splash_offset]
            fade_frame = later[0] if later else None
            if fade_frame is not None:
                fade_frame.save(out_dir / "pc-startup-fade.png")
            report["checks"]["splashFrameRendered"] = True
            report["checks"]["splashShotMs"] = splash_offset
            report["checks"]["splashCornerRgb"] = corner_rgb(splash)
            report["checks"]["splashFrameDark"] = True
            report["checks"]["transitionDelta"] = frame_delta(splash, main_frame)
        else:
            report["checks"]["splashFrameRendered"] = False
            report["checks"]["splashFrameDark"] = False
            report["checks"]["transitionDelta"] = 0.0

        # 白帧（WebView2 首帧前的默认白底）单独度量：从第一帧起连续亮度偏高的时长
        leading_white = []
        for frame in report["frames"]:
            if frame.get("brightness", 0) > 120:
                leading_white.append(frame["offsetMs"])
            else:
                break
        report["checks"]["whiteFlashMs"] = (leading_white[-1] + 100) if leading_white else 0
        report["checks"]["noLongWhiteFlash"] = report["checks"]["whiteFlashMs"] <= 500
        report["checks"]["framesDiffer"] = report["checks"]["transitionDelta"] >= 4.0
        report["checks"]["noConsoleWindow"] = not console_seen and not console_windows(process.pid)
        report["checks"]["mainFrameRendered"] = main_frame.convert("L").getextrema()[1] > 40

        # 关闭窗口应驻留托盘，而不是退出进程
        user32.PostMessageW(window["hwnd"], WM_CLOSE, 0, 0)
        time.sleep(1.2)
        report["checks"]["aliveAfterWindowClose"] = process.poll() is None
        report["checks"]["windowHiddenAfterClose"] = main_window(process.pid) is None
        report["checks"]["noConsoleWindowAfterClose"] = not console_windows(process.pid)

        report["bootMetric"] = read_boot_metric()
        report["pass"] = all(
            [
                report["peSubsystem"] == 2,
                report["checks"]["splashFrameRendered"],
                report["checks"]["splashFrameDark"],
                report["checks"]["noLongWhiteFlash"],
                report["checks"]["framesDiffer"],
                report["checks"]["mainFrameRendered"],
                report["checks"]["noConsoleWindow"],
                report["checks"]["aliveAfterWindowClose"],
                report["checks"]["windowHiddenAfterClose"],
                report["checks"]["noConsoleWindowAfterClose"],
            ]
        )
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()

    report_path = out_dir / "pc-startup-report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"[{'PASS' if report.get('pass') else 'FAIL'}] 报告：{report_path}")
    return 0 if report.get("pass") else 1


if __name__ == "__main__":
    raise SystemExit(main())
