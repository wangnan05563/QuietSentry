#!/usr/bin/env python
"""T08604 联调用的本地 OpenAI 兼容视觉复核服务（测试替身，不是真实 VLM）。

- GET  /v1/models            → 健康检查
- POST /v1/chat/completions  → 返回固定结构的观察 JSON（按场景提示词选择摘要/标签）
用途：验证 Console 的「真实设备事件 → 缩略图 → 流水线 → Observation → UI/对话」链路；
模型推理本身由该替身完成，证据中如实标注，不当作 VLM 精度验证。
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG_PATH = sys.argv[1] if len(sys.argv) > 1 else "stub-vlm.log"


def log(line: str) -> None:
    with open(LOG_PATH, "a", encoding="utf-8") as handle:
        handle.write(line + "\n")


def scene_from(prompt: str) -> str:
    for line in prompt.splitlines():
        if line.startswith("场景："):
            return line.removeprefix("场景：").strip()
    return "未知场景"


class Handler(BaseHTTPRequestHandler):
    server_version = "QuietSentryStubVLM/1.0"

    def log_message(self, fmt, *args):  # noqa: A003 - 基类签名
        pass

    def _cors(self) -> None:
        # Console 运行在自定义来源（http://tauri.localhost），浏览器 fetch 属于跨域请求。
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):  # noqa: N802
        if self.path.rstrip("/") == "/v1/models":
            log(f"{time.strftime('%H:%M:%S')} GET /v1/models 200")
            self._send(
                200,
                {
                    "object": "list",
                    "data": [{"id": "qwen2.5vl:3b", "object": "model", "owned_by": "local"}],
                },
            )
            return
        self._send(404, {"error": "not_found"})

    def do_POST(self):  # noqa: N802
        if self.path.rstrip("/") != "/v1/chat/completions":
            self._send(404, {"error": "not_found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        started = time.time()
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as error:  # noqa: BLE001
            log(f"BAD_BODY {error}")
            self._send(400, {"error": "bad_json"})
            return

        messages = body.get("messages") or []
        user = ""
        for message in messages:
            if message.get("role") != "user":
                continue
            content = message.get("content")
            if isinstance(content, str):
                user = content
            elif isinstance(content, list):
                user = "".join(part.get("text", "") for part in content if isinstance(part, dict))
        images = 0
        for message in messages:
            content = message.get("content")
            if isinstance(content, list):
                images += sum(1 for part in content if isinstance(part, dict) and part.get("type") == "image_url")

        scene = scene_from(user)
        if "宝宝" in scene or "婴儿" in scene:
            observation = {
                "summary": "宝宝在婴儿床内坐起，画面清晰",
                "labels": ["baby_awake"],
                "confidence": 0.84,
                "evidence_indices": [0],
            }
        elif "门口" in scene:
            observation = {
                "summary": "门口有一名陌生人在门外停留",
                "labels": ["stranger"],
                "confidence": 0.88,
                "evidence_indices": [0],
            }
        else:
            observation = {
                "summary": "画面中有人活动，未见异常",
                "labels": ["person_present"],
                "confidence": 0.7,
                "evidence_indices": [0],
            }
        content_text = json.dumps(observation, ensure_ascii=False)
        elapsed_ms = int((time.time() - started) * 1000)
        log(
            f"{time.strftime('%H:%M:%S')} POST /v1/chat/completions scene={scene} images={images} "
            f"model={body.get('model')} latency={elapsed_ms}ms summary={observation['summary']}"
        )
        self._send(
            200,
            {
                "id": "chatcmpl-stub",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": body.get("model") or "qwen2.5vl:3b",
                "choices": [
                    {"index": 0, "message": {"role": "assistant", "content": content_text}, "finish_reason": "stop"}
                ],
                "usage": {"prompt_tokens": 1024, "completion_tokens": 64, "total_tokens": 1088},
            },
        )


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 11434), Handler)
    log(f"{time.strftime('%H:%M:%S')} stub-vlm listening on 127.0.0.1:11434")
    server.serve_forever()
