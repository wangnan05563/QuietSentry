#!/usr/bin/env python3
"""RTSP 子码流探针：原始 TCP 握手 + interleaved RTP 统计。

为什么不用 OpenCV：VideoCapture 只会 SETUP SDP 里的第一条 track（主码流），
子码流需要显式 SETUP trackID=1。本脚本按 RTSP 1.0 + RTP/AVP/TCP 手工握手，
只统计 RTP 时间戳与 marker 位（帧数/帧间隔），不解 H264 负载。
用法：python rtsp_rtp_probe.py <rtsp_url> [持续秒数] [trackID]
"""
import base64
import socket
import sys
import time
from urllib.parse import urlparse


class Rtsp:
    def __init__(self, url):
        parsed = urlparse(url)
        self.host = parsed.hostname
        self.port = parsed.port or 554
        self.path = parsed.path or "/"
        self.user = parsed.username or ""
        self.password = parsed.password or ""
        self.cseq = 0
        self.session = None
        self.sock = socket.create_connection((self.host, self.port), timeout=10)
        self.buf = b""

    def _auth_header(self):
        raw = f"{self.user}:{self.password}".encode()
        return "Authorization: Basic " + base64.b64encode(raw).decode() + "\r\n"

    def request(self, method, uri, extra=""):
        self.cseq += 1
        req = f"{method} {uri} RTSP/1.0\r\nCSeq: {self.cseq}\r\nUser-Agent: qs-probe\r\n"
        if self.user:
            req += self._auth_header()
        if self.session:
            req += f"Session: {self.session}\r\n"
        req += extra + "\r\n"
        self.sock.sendall(req.encode())
        return self._read_response()

    def _read_response(self):
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("closed during response")
            self.buf += chunk
        head, self.buf = self.buf.split(b"\r\n\r\n", 1)
        lines = head.decode("utf-8", "replace").split("\r\n")
        status = int(lines[0].split(" ")[1])
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                key, value = line.split(":", 1)
                headers[key.strip().lower()] = value.strip()
        length = int(headers.get("content-length", "0"))
        while len(self.buf) < length:
            chunk = self.sock.recv(4096)
            if not chunk:
                break
            self.buf += chunk
        body, self.buf = self.buf[:length], self.buf[length:]
        return status, headers, body

    def read_rtp(self):
        """跳过 RTSP 响应，读到一条完整的 interleaved RTP 包。"""
        while True:
            if len(self.buf) >= 4 and self.buf[0:1] == b"$":
                channel = self.buf[1]
                length = int.from_bytes(self.buf[2:4], "big")
                if len(self.buf) >= 4 + length:
                    packet = self.buf[4:4 + length]
                    self.buf = self.buf[4 + length:]
                    return channel, packet
            chunk = self.sock.recv(65536)
            if not chunk:
                return None, None
            self.buf += chunk


def main():
    url = sys.argv[1]
    duration = float(sys.argv[2]) if len(sys.argv) > 2 else 60.0
    track = sys.argv[3] if len(sys.argv) > 3 else "1"
    base = url.rsplit("/stream/", 1)[0] if "/stream/" in url else url.rstrip("/")

    rtsp = Rtsp(url)
    status, _, _ = rtsp.request("OPTIONS", url)
    print(f"OPTIONS {status}", flush=True)
    status, headers, sdp = rtsp.request("DESCRIBE", url, "Accept: application/sdp\r\n")
    print(f"DESCRIBE {status} sdp_bytes={len(sdp)}", flush=True)
    if status != 200:
        return 2
    status, headers, _ = rtsp.request(
        "SETUP", f"{base}/trackID={track}",
        "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n")
    print(f"SETUP {status} transport={headers.get('transport')}", flush=True)
    rtsp.session = headers.get("session", "").split(";")[0]
    status, _, _ = rtsp.request("PLAY", url, "Range: npt=0.000-\r\n")
    print(f"PLAY {status}", flush=True)
    if status != 200:
        return 3

    started = time.time()
    timestamps = {}
    frames = 0
    packets = 0
    first_frame_at = None
    last_at = None
    while time.time() - started < duration:
        channel, packet = rtsp.read_rtp()
        if packet is None:
            print("STREAM_ENDED", flush=True)
            break
        if channel != 0 or len(packet) < 12:
            continue
        packets += 1
        ts = int.from_bytes(packet[4:8], "big")
        marker = packet[1] & 0x80
        now = time.time() - started
        if ts not in timestamps:
            timestamps[ts] = now
            if first_frame_at is None:
                first_frame_at = now
        if marker:
            frames += 1
        last_at = now

    elapsed = last_at if last_at else 0.0
    print(
        f"SUMMARY frames={frames} packets={packets} elapsed={elapsed:.1f}s "
        f"fps={frames / elapsed if elapsed > 0 else 0:.2f} "
        f"first={first_frame_at if first_frame_at is not None else -1:.2f}s",
        flush=True,
    )
    try:
        rtsp.request("TEARDOWN", url)
    except Exception:  # noqa: BLE001 - 收尾失败不影响统计结论
        pass
    rtsp.sock.close()
    return 0 if frames > 0 else 4


if __name__ == "__main__":
    sys.exit(main())
