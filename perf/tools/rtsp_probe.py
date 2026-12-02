"""RTSP 拉流探针：验证第三方客户端（VLC/ffmpeg 等价路径）能否取到 H264 画面。

为什么用 OpenCV 而不是 VLC：本机未安装 VLC/ffmpeg，但 opencv-python 带 FFMPEG 预编译后端，
走的是同一套 RTSP/RTP 协议栈，且能精确记录首帧时间与逐帧到达节奏。
用法：python rtsp_probe.py <url> [持续秒数] [输出帧路径]
"""
import os
import sys
import time

os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")

import cv2


def main() -> int:
    url = sys.argv[1]
    duration = float(sys.argv[2]) if len(sys.argv) > 2 else 60.0
    snapshot = sys.argv[3] if len(sys.argv) > 3 else None

    cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
    if not cap.isOpened():
        print("OPEN_FAIL", flush=True)
        return 2

    started = time.time()
    first_frame = None
    frames = 0
    last_frame_at = None
    gaps = []
    prev_at = None

    while time.time() - started < duration:
        ok, frame = cap.read()
        now = time.time()
        if not ok:
            print(f"READ_FAIL at {now - started:.1f}s frames={frames}", flush=True)
            break
        if first_frame is None:
            first_frame = now - started
            print(f"FIRST_FRAME {first_frame:.2f}s shape={frame.shape}", flush=True)
            if snapshot:
                cv2.imwrite(snapshot, frame)
                print(f"SNAPSHOT {snapshot}", flush=True)
        frames += 1
        if prev_at is not None:
            gaps.append(now - prev_at)
        prev_at = now
        last_frame_at = now

    elapsed = (last_frame_at - started) if last_frame_at else 0.0
    fps = frames / elapsed if elapsed > 0 else 0.0
    max_gap = max(gaps) if gaps else 0.0
    over_1s = sum(1 for g in gaps if g > 1.0)
    print(
        f"SUMMARY frames={frames} elapsed={elapsed:.1f}s fps={fps:.2f} "
        f"first={first_frame if first_frame is not None else -1:.2f}s "
        f"max_gap={max_gap:.2f}s gaps_over_1s={over_1s}",
        flush=True,
    )
    cap.release()
    return 0 if frames > 0 else 3


if __name__ == "__main__":
    sys.exit(main())
