# -*- coding: utf-8 -*-
"""通过 CDP 驱动 PC Console 真实 exe，走手动添加设备与配对全流程。

前置：exe 以 --remote-debugging-port=9223 启动；
模拟器/真机 8443 已 adb forward 到 PC 18443。
"""
import json
import time
import urllib.request

import websocket

CDP = "http://127.0.0.1:9223/json/list"
C = None


def find_page():
    for t in json.load(urllib.request.urlopen(CDP, timeout=5)):
        if t.get("type") == "page" and "QuietSentry" in t.get("title", ""):
            return t["webSocketDebuggerUrl"]
    raise RuntimeError("QuietSentry Console 页面未找到")


class Cdp:
    def __init__(self, url):
        self.ws = websocket.create_connection(url, timeout=30)
        self.seq = 0

    def cmd(self, method, **params):
        self.seq += 1
        self.ws.send(json.dumps({"id": self.seq, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.seq:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg.get("result", {})

    def js(self, expr, await_promise=False):
        r = self.cmd("Runtime.evaluate", expression=expr, returnByValue=True,
                     awaitPromise=await_promise)
        exc = r.get("exceptionDetails")
        if exc:
            raise RuntimeError("JS 异常: " + json.dumps(exc, ensure_ascii=False)[:600])
        return r.get("result", {}).get("value")


def click_text(text_sub):
    expr = f"""
    (() => {{
      const b = [...document.querySelectorAll('button')].find(
        x => x.textContent.replace(/\\s+/g,'').includes({text_sub!r}.replace(/\\s+/g,'')));
      if (b) {{ b.click(); return b.textContent.trim(); }}
      return null;
    }})()
    """
    return C.js(expr)


def set_by_id(el_id, value):
    expr = f"""
    (() => {{
      const el = document.getElementById({el_id!r});
      if (!el) return 'no-input';
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, {value!r});
      el.dispatchEvent(new Event('input', {{bubbles: true}}));
      return 'ok';
    }})()
    """
    return C.js(expr)


def dialog_snapshot():
    return C.js("""
    (() => {
      const m = document.querySelector('.modal');
      return {
        open: !!m,
        text: m ? m.textContent.replace(/\\s+/g, ' ').slice(0, 500) : '',
        values: m ? [...m.querySelectorAll('input')].map(i => ({id: i.id, value: i.value})) : [],
      };
    })()
    """)


def main():
    global C
    C = Cdp(find_page())
    log = {}

    # 0. 初始设备列表
    log["initial_devices"] = C.js("""
    (() => [...document.querySelectorAll('.device-card, [class*=device] h3')]
      .map(x => x.textContent.trim().slice(0, 40)).slice(0, 8))()
    """)
    print("初始设备:", log["initial_devices"])

    # 1. 打开添加设备
    C.js('document.querySelectorAll("button")[0].click()')  # 监控视图
    time.sleep(0.8)
    print("点击添加设备:", click_text("添加设备"))
    time.sleep(1.0)

    # 2. 等待自动扫描结束
    for _ in range(12):
        scanning = C.js("!![...document.querySelectorAll('.notice')].find(n => n.textContent.includes('正在扫描'))")
        if not scanning:
            break
        time.sleep(0.5)
    log["scan"] = C.js("""
    (() => ({
      notices: [...document.querySelectorAll('.modal .notice')].map(n => n.textContent.trim().slice(0, 160)),
      scanMeta: document.querySelector('.modal .settings-meta')?.textContent || '',
    }))()
    """)
    print("扫描结果:", json.dumps(log["scan"], ensure_ascii=False, indent=1))

    # 3. 进入手动输入
    print("手动入口:", click_text("手动输入 IP 与端口"))
    time.sleep(0.6)
    print("host:", set_by_id("deviceHost", "127.0.0.1"))
    print("port:", set_by_id("devicePort", "18443"))
    print("检测地址:", click_text("检测地址"))
    time.sleep(2.5)
    log["probe"] = C.js("""
    (() => ({
      notices: [...document.querySelectorAll('.modal .notice')].map(n => n.textContent.trim().slice(0, 220)),
    }))()
    """)
    print("探测:", json.dumps(log["probe"], ensure_ascii=False, indent=1))

    # 4. 指纹 + 配对码
    print("fingerprint:", set_by_id("deviceFingerprint", "DA:16:BA:7C:85:94:F7:25"))
    print("pairCode:", set_by_id("pairCode", "314159"))
    time.sleep(0.4)
    print("安全配对:", click_text("安全配对"))
    time.sleep(2.0)
    log["paired"] = dialog_snapshot()
    print("配对后对话框:", json.dumps(log["paired"], ensure_ascii=False, indent=1))

    # 5. 关闭对话框，查看设备列表
    C.js("document.querySelector('.modal .icon-button')?.click()")
    time.sleep(1.0)
    click_text("设备")
    time.sleep(1.0)
    log["device_list"] = C.js("""
    (() => ({
      cards: [...document.querySelectorAll('.device-card, .card')].map(c => c.textContent.replace(/\\s+/g,' ').slice(0, 140)).slice(0, 8),
    }))()
    """)
    print("设备列表:", json.dumps(log["device_list"], ensure_ascii=False, indent=1))

    with open("tools/verify/ui-artifacts/pc-pair-log.json", "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)
    print("日志已写 tools/verify/ui-artifacts/pc-pair-log.json")


if __name__ == "__main__":
    main()
