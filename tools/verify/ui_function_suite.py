# -*- coding: utf-8 -*-
"""QuietSentry Console 功能点级 UI 回归（v20261206-3 / T08530–T08538）。

驱动方式：真实 Tauri 窗口 + WebView2 远程调试端口（验收时临时写入
tauri.conf.json 的 additionalBrowserArgs，验收后回退）。
所有断言基于渲染后的 DOM 与真实下载/通知结果，截图落在 docs/evidence/<task>/。

用法：
    python tools/verify/ui_function_suite.py                 # 全部 9 条
    python tools/verify/ui_function_suite.py T08530 T08531   # 指定任务
"""
from __future__ import annotations

import glob
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

import websocket

CDP_HTTP = os.environ.get("QS_CDP", "http://127.0.0.1:9223/json/list")
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
EVID = os.path.join(ROOT, "docs", "evidence")
DOWNLOADS = os.path.join(os.path.expanduser("~"), "Downloads")


# ---------------------------------------------------------------- CDP client
class Cdp:
    def __init__(self, url: str):
        self.ws = websocket.create_connection(url, timeout=60)
        self.seq = 0

    def cmd(self, method: str, **params):
        self.seq += 1
        self.ws.send(json.dumps({"id": self.seq, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.seq:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg.get("result", {})

    def js(self, expr: str, await_promise: bool = False, user_gesture: bool = False):
        r = self.cmd("Runtime.evaluate", expression=expr, returnByValue=True,
                     awaitPromise=await_promise, userGesture=user_gesture)
        exc = r.get("exceptionDetails")
        if exc:
            raise RuntimeError("JS 异常: " + json.dumps(exc, ensure_ascii=False)[:800])
        return r.get("result", {}).get("value")

    def shot(self, path: str):
        data = self.cmd("Page.captureScreenshot", format="png")["data"]
        import base64
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
        return path


def connect() -> Cdp:
    for _ in range(30):
        try:
            targets = json.load(urllib.request.urlopen(CDP_HTTP, timeout=3))
            for t in targets:
                if t.get("type") == "page" and "QuietSentry" in (t.get("title") or ""):
                    return Cdp(t["webSocketDebuggerUrl"])
        except Exception:
            pass
        time.sleep(1)
    raise SystemExit("未找到 QuietSentry Console 页面（CDP %s）" % CDP_HTTP)


# ---------------------------------------------------------------- JS helpers
JS_CLICK_TEXT = """
(() => {
  const norm = s => (s || '').replace(/\\s+/g, '');
  const text = %s;
  const scope = %s ? document.querySelector(%s) : document;
  if (!scope) return {ok:false, reason:'scope-missing'};
  const btn = [...scope.querySelectorAll('button, a')].find(el => norm(el.textContent).includes(norm(text)));
  if (!btn) return {ok:false, reason:'not-found', labels:[...scope.querySelectorAll('button')].map(b=>b.textContent.trim()).slice(0,40)};
  if (btn.disabled) return {ok:false, reason:'disabled', text: btn.textContent.trim()};
  btn.click();
  return {ok:true, text: btn.textContent.trim()};
})()
"""

JS_SET_INPUT = """
(() => {
  const sel = %s;
  const value = %s;
  const el = document.querySelector(sel);
  if (!el) return {ok:false, reason:'no-input'};
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', {bubbles:true}));
  el.dispatchEvent(new Event('change', {bubbles:true}));
  return {ok:true, value: el.value};
})()
"""

JS_STATE = """
(() => {
  const dialogs = [...document.querySelectorAll('[role=dialog]')].map(d => d.getAttribute('aria-label') || d.textContent.slice(0,40));
  return {
    hash: location.hash,
    title: document.title,
    firstRun: Boolean(document.querySelector('.first-run')),
    dialogs,
    toast: (document.querySelector('.toast') || {}).textContent || '',
    buttons: [...document.querySelectorAll('button')].map(b => b.textContent.replace(/\\s+/g,' ').trim()).filter(Boolean),
    bodyText: document.body.innerText.slice(0, 4000)
  };
})()
"""


def click_text(c, text: str, scope_sel: str = "", wait: float = 0.6):
    expr = JS_CLICK_TEXT % (json.dumps(text), json.dumps(scope_sel), json.dumps(scope_sel))
    r = c.js(expr, user_gesture=True)
    time.sleep(wait)
    return r


def set_input(c, selector: str, value: str):
    return c.js(JS_SET_INPUT % (json.dumps(selector), json.dumps(value)))


def state(c):
    return c.js(JS_STATE)


def wait_toast(c, timeout=4.0):
    end = time.time() + timeout
    while time.time() < end:
        t = c.js("(document.querySelector('.toast')||{}).textContent||''")
        if t:
            return t
        time.sleep(0.15)
    return ""


def wait_toast_gone(c, timeout=6.0):
    end = time.time() + timeout
    while time.time() < end:
        if not c.js("(document.querySelector('.toast')||{}).textContent||''"):
            return True
        time.sleep(0.2)
    return False


def snapshot_downloads(pattern):
    files = glob.glob(pattern)
    return {f: os.stat(f).st_mtime_ns for f in files}


def wait_new_file(pattern: str, before: dict, timeout=8.0):
    """等待出现新文件或被覆盖（mtime_ns 变化），返回 (最新文件, 是否新增/更新)。"""
    end = time.time() + timeout
    while time.time() < end:
        files = glob.glob(pattern)
        changed = [f for f in files if f not in before or os.stat(f).st_mtime_ns > before[f]]
        if changed:
            newest = max(changed, key=lambda f: os.stat(f).st_mtime_ns)
            return newest, True
        time.sleep(0.2)
    files = glob.glob(pattern)
    newest = max(files, key=os.path.getmtime) if files else None
    return newest, False


def close_dialog(c):
    c.js("""
    (() => {
      const btn = document.querySelector('.modal .dialog-head .icon-button');
      if (btn) { btn.click(); return true; }
      return false;
    })()
    """)
    time.sleep(0.5)


def navigate(c, view: str):
    c.js("location.hash = '#%s'" % view)
    time.sleep(0.8)


def newest(pattern: str):
    files = glob.glob(pattern)
    return max(files, key=os.path.getmtime) if files else None


# ---------------------------------------------------------------- step recorder
class Case:
    def __init__(self, task: str, name: str):
        self.task = task
        self.name = name
        self.steps = []
        self.shots = []

    def add(self, title, expected, actual, ok, shot=None):
        self.steps.append({
            "title": title, "expected": expected, "actual": actual,
            "status": "passed" if ok else "failed", "shot": shot,
        })
        return ok

    def capture(self, c, label):
        path = os.path.join(EVID, self.task.lower(), "%s-%s.png" % (self.name, label))
        c.shot(path)
        self.shots.append(path)
        return path


# ---------------------------------------------------------------- test cases
def t08530(c: Cdp) -> Case:
    """添加监控设备：监控工作台 → 添加设备。"""
    case = Case("T08530", "add-device-monitor")
    navigate(c, "monitor")
    st = state(c)
    case.add("监控工作台渲染", "存在「添加设备」按钮与四路监控卡片",
             "hash=%s, 按钮=%s" % (st["hash"], "添加设备" in st["buttons"]),
             st["hash"] == "#monitor" and "添加设备" in st["buttons"],
             case.capture(c, "01-monitor"))

    r = click_text(c, "添加设备", scope_sel=".head-actions", wait=1.0)
    st = state(c)
    opened = any("添加 Android 设备" in d for d in st["dialogs"])
    case.add("正向：打开添加设备弹窗", "弹出「添加 Android 设备」模态框，1 发现步骤激活",
             "click=%s, dialogs=%s" % (r, st["dialogs"]), opened,
             case.capture(c, "02-dialog-open"))
    if not opened:
        return case

    # mDNS 扫描最多 3 秒，等结果
    time.sleep(3.5)
    body = state(c)["bodyText"]
    has_list = "局域网发现结果" in body
    has_empty = "未发现可用的 HTTPS 设备" in body
    case.add("正向：局域网发现结果区渲染", "出现扫描结果列表或明确的空结果提示",
             "list=%s, empty=%s" % (has_list, has_empty), has_list and (has_empty or "选择" in body),
             case.capture(c, "03-discovery-result"))

    # 重复执行：关闭后再次打开，不叠加模态框
    close_dialog(c)
    st1 = state(c)
    r2 = click_text(c, "添加设备", scope_sel=".head-actions", wait=1.0)
    time.sleep(0.8)
    st2 = state(c)
    case.add("重复：关闭后二次打开", "仅 1 个模态框，无叠加、无残留报错",
             "after-close dialogs=%s, reopen=%s, dialogs=%s" % (st1["dialogs"], r2, st2["dialogs"]),
             len(st2["dialogs"]) == 1 and not st2["dialogs"][0].startswith("错误"),
             case.capture(c, "04-reopen"))

    # 反向：切到手动入口，空主机名 + HTTP-only 端口
    r = click_text(c, "手动输入 IP 与端口", scope_sel=".modal", wait=0.8)
    case.add("步骤切换：手动输入 IP 与端口", "进入 2 配对表单",
             "click=%s, 表单host=%s" % (r, c.js("Boolean(document.querySelector('#deviceHost'))")),
             bool(c.js("Boolean(document.querySelector('#deviceHost'))")))

    set_input(c, "#deviceHost", "")
    click_text(c, "提交", scope_sel=".modal", wait=0.6) if "提交" in state(c)["buttons"] else None
    # 表单提交按钮文案以页面为准，直接触发表单 submit
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    case.add("反向：主机名为空", "提示「请输入设备 IP 或主机名。」",
             "提示存在=%s" % ("请输入设备 IP 或主机名" in body), "请输入设备 IP 或主机名" in body,
             case.capture(c, "05-negative-empty-host"))

    set_input(c, "#deviceHost", "192.168.1.90")
    set_input(c, "#devicePort", "8080")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    case.add("反向：HTTP-only 端口 8080", "拒绝配对并提示「HTTP-only 不能配对」",
             "提示存在=%s" % ("HTTP-only 不能配对" in body), "HTTP-only 不能配对" in body,
             case.capture(c, "06-negative-http-only"))

    # 边界：端口越界 / 非整数
    set_input(c, "#devicePort", "65536")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    native = c.js("""
    (() => {
      const el = document.querySelector('#devicePort');
      return el && el.validity ? {overflow: el.validity.rangeOverflow, msg: el.validationMessage} : null;
    })()
    """)
    blocked = bool(native and native.get("overflow"))
    case.add("边界：端口 65536", "被 1–65535 约束拦截（原生 rangeOverflow 或应用提示）",
             "native=%s, 应用提示=%s" % (native, "端口必须是 1–65535" in body),
             blocked or "端口必须是 1–65535" in body,
             case.capture(c, "07-boundary-port"))

    set_input(c, "#devicePort", "abc")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.4)
    body = state(c)["bodyText"]
    case.add("边界：端口非整数", "仍提示端口必须为 1–65535 的整数，页面不崩溃",
             "提示存在=%s" % ("端口必须是 1–65535" in body), "端口必须是 1–65535" in body)

    close_dialog(c)
    st = state(c)
    case.add("收尾：关闭弹窗", "回到监控工作台，无残留模态框/报错",
             "dialogs=%s" % st["dialogs"], st["dialogs"] == [],
             case.capture(c, "08-closed"))
    return case


def t08531(c: Cdp) -> Case:
    """显示全部监控项：监控工作台 → 全部。"""
    case = Case("T08531", "show-all-monitor")
    navigate(c, "monitor")
    st = state(c)
    cards = c.js("document.querySelectorAll('.monitor-grid .camera-card, .monitor-grid article').length")
    devices = c.js("document.querySelectorAll('.monitor-grid .device-card, .monitor-grid .camera-card').length")
    # CameraCard 根节点 class 以实际 DOM 为准，退回统计网格子节点
    grid_children = c.js("document.querySelector('.monitor-grid') ? document.querySelector('.monitor-grid').children.length : 0")
    case.add("监控项全量展示", "监控网格展示全部可监控设备（同屏上限 4 路）",
             "gridChildren=%s, cards=%s, devices=%s" % (grid_children, cards, devices),
             grid_children >= 1,
             case.capture(c, "01-monitor-grid"))

    st = state(c)
    has_all = "全部" in st["buttons"]
    case.add("「全部」入口存在", "最近事件面板存在「全部」按钮", "存在=%s" % has_all, has_all)

    r = click_text(c, "全部", scope_sel=".event-panel", wait=1.0)
    st = state(c)
    heading = c.js("(document.querySelector('h1')||{}).textContent||''")
    rows = c.js("document.querySelectorAll('.event-table tbody tr').length")
    total = c.js("(document.body.innerText.match(/共 (\\d+) 条记录/)||[])[1] || null")
    empty = "没有符合条件的事件" in st["bodyText"]
    case.add("正向：点击「全部」进入事件中心", "进入事件中心页面并列出全部事件（无筛选）",
             "click=%s, heading=%s, hash=%s, rows=%s, empty=%s" % (r, heading, st["hash"], rows, empty),
             "事件中心" in heading and rows >= 1,
             case.capture(c, "02-events-all"))

    # 重复：回监控再点一次，结果一致
    navigate(c, "monitor")
    click_text(c, "全部", scope_sel=".event-panel", wait=1.0)
    rows2 = c.js("document.querySelectorAll('.event-table tbody tr').length")
    case.add("重复：再次进入全部", "两次行数一致，无重复累加",
             "第一次=%s, 第二次=%s" % (rows, rows2), rows == rows2,
             case.capture(c, "03-repeat"))

    # 边界：筛选全部类型 + 全部时间范围时行数=总记录数
    sel = c.js("""
    (() => {
      const sels=[...document.querySelectorAll('.filters select')];
      return sels.map(s=>s.value);
    })()
    """)
    case.add("边界：默认筛选为「全部类型/全部演示数据」", "默认不缩小数据范围",
             "selects=%s" % sel, sel == ["all", "all"] if len(sel) == 2 else False)
    return case


def t08532(c: Cdp) -> Case:
    """导出事件清单：事件中心 → 导出事件清单。"""
    case = Case("T08532", "export-events")
    navigate(c, "events")
    st = state(c)
    case.add("事件中心渲染", "存在「导出事件清单」按钮",
             "buttons 命中=%s" % ("导出事件清单" in st["buttons"]), "导出事件清单" in st["buttons"])

    before = snapshot_downloads(os.path.join(DOWNLOADS, "quietsentry-events*.csv"))
    r = click_text(c, "导出事件清单", scope_sel=".head-actions", wait=0.8)
    toast = wait_toast(c)
    after, fresh = wait_new_file(os.path.join(DOWNLOADS, "quietsentry-events*.csv"), before)
    rows = 0
    header = ""
    if fresh:
        text = open(after, encoding="utf-8-sig").read()
        lines = [l for l in text.splitlines() if l.strip()]
        header = lines[0] if lines else ""
        rows = max(0, len(lines) - 1)
    case.add("正向：导出 CSV", "触发下载、提示已导出、文件含表头与事件行",
             "click=%s, toast=%s, file=%s, rows=%s, header=%s" % (r, toast, after, rows, header[:60]),
             fresh and "已导出" in toast and rows >= 1,
             case.capture(c, "01-export-toast"))

    # 重复：连续第二次导出
    before2 = snapshot_downloads(os.path.join(DOWNLOADS, "quietsentry-events*.csv"))
    wait_toast_gone(c)
    click_text(c, "导出事件清单", scope_sel=".head-actions", wait=0.8)
    toast2 = wait_toast(c)
    after2, fresh2 = wait_new_file(os.path.join(DOWNLOADS, "quietsentry-events*.csv"), before2)
    case.add("重复：连续导出两次", "第二次同样成功，不覆盖失败、不报错",
             "toast=%s, file=%s, new=%s" % (toast2, after2, fresh2),
             fresh2 and "已导出" in toast2,
             case.capture(c, "02-export-repeat"))

    # 反向：筛选无结果后导出，仍应导出表头且提示成功
    set_input(c, "input[type=search]", "不存在的设备XYZ")
    time.sleep(0.6)
    empty = "没有符合条件的事件" in state(c)["bodyText"]
    before3 = snapshot_downloads(os.path.join(DOWNLOADS, "quietsentry-events*.csv"))
    wait_toast_gone(c)
    click_text(c, "导出事件清单", scope_sel=".head-actions", wait=0.8)
    toast3 = wait_toast(c)
    after3, fresh3 = wait_new_file(os.path.join(DOWNLOADS, "quietsentry-events*.csv"), before3)
    rows3 = -1
    if fresh3:
        lines = [l for l in open(after3, encoding="utf-8-sig").read().splitlines() if l.strip()]
        rows3 = max(0, len(lines) - 1)
    case.add("反向：空结果导出", "空筛选下仍可导出（仅表头），不报错",
             "empty=%s, toast=%s, file=%s, rows=%s" % (empty, toast3, after3, rows3),
             empty and fresh3 and rows3 == 0 and "已导出" in toast3,
             case.capture(c, "03-export-empty"))

    set_input(c, "input[type=search]", "")
    time.sleep(0.5)
    return case


def t08533(c: Cdp) -> Case:
    """填写事件标签示例：事件中心搜索框（例如：前门、人形）。"""
    case = Case("T08533", "event-search")
    navigate(c, "events")
    ph = c.js("document.querySelector('input[type=search]') ? document.querySelector('input[type=search]').placeholder : ''")
    case.add("搜索框与示例占位符", "占位符为「例如：前门、人形」",
             "placeholder=%s" % ph, ph == "例如：前门、人形")

    total = c.js("document.querySelectorAll('.event-table tbody tr').length")
    set_input(c, "input[type=search]", "前门")
    time.sleep(0.6)
    rows = c.js("document.querySelectorAll('.event-table tbody tr').length")
    titles = c.js("[...document.querySelectorAll('.event-table tbody tr td:first-child')].map(td=>td.innerText)")
    case.add("正向：按设备名筛选「前门」", "仅保留前门事件，行数减少且标题匹配",
             "total=%s, rows=%s, titles=%s" % (total, rows, titles),
             0 < rows < total and all("前门" in t for t in titles),
             case.capture(c, "01-filter-device"))

    set_input(c, "input[type=search]", "人形")
    time.sleep(0.6)
    rows2 = c.js("document.querySelectorAll('.event-table tbody tr').length")
    titles2 = c.js("[...document.querySelectorAll('.event-table tbody tr td:first-child')].map(td=>td.innerText)")
    case.add("正向：按事件类型词「人形」筛选", "命中包含「人形」的事件",
             "rows=%s, titles=%s" % (rows2, titles2), rows2 >= 1 and all("人形" in t for t in titles2),
             case.capture(c, "02-filter-type"))

    # 重复：清空后重输，结果稳定
    set_input(c, "input[type=search]", "")
    time.sleep(0.4)
    back = c.js("document.querySelectorAll('.event-table tbody tr').length")
    set_input(c, "input[type=search]", "前门")
    time.sleep(0.6)
    rows3 = c.js("document.querySelectorAll('.event-table tbody tr').length")
    case.add("重复：清空再输入", "清空恢复全量、重输得到相同结果",
             "clear=%s, again=%s" % (back, rows3), back == total and rows3 == rows,
             case.capture(c, "03-repeat"))

    # 反向：无匹配
    set_input(c, "input[type=search]", "不存在的设备XYZ")
    time.sleep(0.6)
    body = state(c)["bodyText"]
    empty = c.js("document.querySelectorAll('.event-table tbody tr').length")
    case.add("反向：无匹配关键词", "0 行并显示空状态（含总数）",
             "rows=%s, emptyText=%s" % (empty, "没有符合条件的事件" in body),
             empty == 0 and "没有符合条件的事件" in body,
             case.capture(c, "04-no-match"))

    # 边界：超长输入 + 前后空格
    set_input(c, "input[type=search]", "  " + "前门" + "  ")
    time.sleep(0.5)
    rows4 = c.js("document.querySelectorAll('.event-table tbody tr').length")
    set_input(c, "input[type=search]", "X" * 512)
    time.sleep(0.5)
    body = state(c)["bodyText"]
    rows5 = c.js("document.querySelectorAll('.event-table tbody tr').length")
    case.add("边界：前后空格 / 512 字符输入", "空格被 trim；超长输入不崩溃并给出空状态",
             "trimmedRows=%s, longRows=%s, empty=%s" % (rows4, rows5, "没有符合条件的事件" in body),
             rows4 == rows and rows5 == 0 and "没有符合条件的事件" in body,
             case.capture(c, "05-boundary"))

    set_input(c, "input[type=search]", "")
    time.sleep(0.4)
    return case


def t08534(c: Cdp) -> Case:
    """添加新设备：设备管理 → 添加设备。"""
    case = Case("T08534", "add-device-page")
    navigate(c, "devices")
    st = state(c)
    count = c.js("document.querySelectorAll('.device-grid .device-card').length")
    case.add("设备管理渲染", "显示已授权设备列表与「添加设备」按钮",
             "hash=%s, 设备卡片=%s, 按钮=%s" % (st["hash"], count, "添加设备" in st["buttons"]),
             st["hash"] == "#devices" and count >= 1 and "添加设备" in st["buttons"],
             case.capture(c, "01-devices"))

    r = click_text(c, "添加设备", scope_sel=".head-actions", wait=1.0)
    st = state(c)
    opened = any("添加 Android 设备" in d for d in st["dialogs"])
    case.add("正向：打开添加新设备弹窗", "弹出添加设备模态框并自动扫描",
             "click=%s, dialogs=%s" % (r, st["dialogs"]), opened,
             case.capture(c, "02-dialog"))
    if not opened:
        return case

    time.sleep(3.5)
    body = state(c)["bodyText"]
    case.add("正向：发现步骤可完成", "扫描结束并给出设备列表或空结果提示",
             "发现结果区=%s, 空提示=%s" % ("局域网发现结果" in body, "未发现可用的 HTTPS 设备" in body),
             "局域网发现结果" in body and ("选择" in body or "未发现可用的 HTTPS 设备" in body),
             case.capture(c, "03-discovery"))

    # 重复：重新扫描两次不叠加结果
    r1 = click_text(c, "重新扫描", scope_sel=".modal", wait=0.4)
    scanning = "正在扫描局域网设备" in state(c)["bodyText"]
    time.sleep(3.5)
    lists = c.js("document.querySelectorAll('.discovered-list').length")
    empty_after = "未发现可用的 HTTPS 设备" in state(c)["bodyText"]
    case.add("重复：重新扫描", "扫描中显示进度提示，结束后结果区唯一（列表或空结果）",
             "click=%s, scanning=%s, lists=%s, empty=%s" % (r1, scanning, lists, empty_after),
             r1.get("ok") and scanning and (lists == 1 or (lists == 0 and empty_after)),
             case.capture(c, "04-rescan"))

    # 反向：端口 80（HTTP-only）
    click_text(c, "手动输入 IP 与端口", scope_sel=".modal", wait=0.8)
    set_input(c, "#deviceHost", "192.168.1.57")
    set_input(c, "#devicePort", "80")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    case.add("反向：端口 80", "拒绝 HTTP-only 配对",
             "提示存在=%s" % ("HTTP-only 不能配对" in body), "HTTP-only 不能配对" in body,
             case.capture(c, "05-negative-http"))

    # 边界：端口 65535 + 空配对码 → 校验失败但不崩溃
    set_input(c, "#devicePort", "65535")
    set_input(c, "#pairCode", "")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(4.0)
    body = state(c)["bodyText"]
    err = c.js("(document.querySelector('.modal .notice.danger')||{}).textContent||''")
    now_count = c.js("document.querySelectorAll('.device-grid .device-card').length")
    case.add("边界：端口 65535、配对码为空", "给出明确的配对/上限校验提示，不崩溃、不新增设备",
             "错误=%s, 设备数=%s（初始 %s）" % (err[:80], now_count, count),
             bool(err) and now_count == count,
             case.capture(c, "06-boundary"))

    close_dialog(c)
    st = state(c)
    case.add("收尾：关闭弹窗", "回到设备管理，无残留模态框",
             "dialogs=%s" % st["dialogs"], st["dialogs"] == [],
             case.capture(c, "07-closed"))
    return case


def t08535(c: Cdp) -> Case:
    """查看设备发现结果：设备管理 → 查看发现结果。"""
    case = Case("T08535", "discovery-result")
    navigate(c, "devices")
    body = state(c)["bodyText"]
    has_banner = "发现" in body and "不安全设备" in body
    case.add("发现结果横幅", "设备管理顶部显示不安全设备发现横幅与「查看发现结果」",
             "banner=%s, 按钮=%s" % (has_banner, "查看发现结果" in state(c)["buttons"]), has_banner)

    r = click_text(c, "查看发现结果", scope_sel=".discovery-banner", wait=1.0)
    st = state(c)
    opened = any("添加 Android 设备" in d for d in st["dialogs"])
    case.add("正向：打开发现结果", "弹窗展示局域网发现结果（mDNS 扫描）",
             "click=%s, dialogs=%s" % (r, st["dialogs"]), opened,
             case.capture(c, "01-open"))
    if not opened:
        return case

    time.sleep(3.5)
    body = state(c)["bodyText"]
    items = c.js("document.querySelectorAll('.discovered-item').length")
    elapsed = c.js("(document.body.innerText.match(/扫描耗时 (\\d+) ms/)||[])[1] || null")
    case.add("正向：发现列表/空结果与耗时", "展示发现条目或空结果，并显示扫描耗时",
             "items=%s, elapsed=%s, 空结果=%s" % (items, elapsed, "未发现可用的 HTTPS 设备" in body),
             (items >= 1 or "未发现可用的 HTTPS 设备" in body) and elapsed is not None,
             case.capture(c, "02-result"))

    # 重复：重新扫描
    before = c.js("document.querySelectorAll('.discovered-item').length")
    click_text(c, "重新扫描", scope_sel=".modal", wait=0.4)
    scanning = "正在扫描局域网设备" in state(c)["bodyText"]
    time.sleep(3.5)
    after = c.js("document.querySelectorAll('.discovered-item').length")
    case.add("重复：重新扫描结果稳定", "扫描期间提示出现，结束后条目数不重复累加",
             "before=%s, scanning=%s, after=%s" % (before, scanning, after),
             scanning and after == before,
             case.capture(c, "03-rescan"))

    # 边界：空结果时手动入口仍可用
    fallback = c.js("(document.body.innerText.match(/手动入口始终保底/)||null) !== null")
    click_text(c, "手动输入 IP 与端口", scope_sel=".modal", wait=0.8)
    manual = bool(c.js("Boolean(document.querySelector('#deviceHost'))"))
    case.add("边界：无发现设备时手动入口保底", "空结果仍可切换手动输入表单",
             "fallbackHint=%s, manualForm=%s" % (fallback, manual), manual,
             case.capture(c, "04-manual-fallback"))

    close_dialog(c)
    return case


def t08536(c: Cdp) -> Case:
    """HTTP-only 设备配对限制：设备管理 → HTTP-only 设备不能配对。"""
    case = Case("T08536", "http-only-limit")
    navigate(c, "devices")
    st = state(c)
    card = c.js("Boolean(document.querySelector('.insecure-card'))")
    case.add("HTTP-only 不安全卡片", "存在「后院摄像头 · 公开发现信息」不安全设备卡片",
             "card=%s" % card, card,
             case.capture(c, "01-insecure-card"))

    btn = c.js("""
    (() => {
      const b=[...document.querySelectorAll('.insecure-card button')].find(x=>x.textContent.includes('不能配对'));
      return b ? {disabled:b.disabled, title:b.title, text:b.textContent.trim()} : null;
    })()
    """)
    case.add("正向：配对按钮禁用", "「不能配对」按钮 disabled，title 说明原因",
             "button=%s" % btn, bool(btn) and btn["disabled"] and "HTTP-only" in (btn["title"] or ""),
             case.capture(c, "02-disabled-button"))

    notice = c.js("(document.querySelector('.insecure-card .notice')||{}).textContent||''")
    case.add("正向：数据面隔离说明", "明确不会发送配对码、令牌、事件或控制命令",
             "notice=%s" % notice[:80], "配对码" in notice and "令牌" in notice)

    # 反向：强制点击禁用按钮不触发配对
    before = len(state(c)["dialogs"])
    c.js("""
    (() => {
      const b=[...document.querySelectorAll('.insecure-card button')].find(x=>x.textContent.includes('不能配对'));
      if (b) { b.disabled=false; b.click(); b.disabled=true; }
      return true;
    })()
    """)
    time.sleep(0.8)
    after = state(c)["dialogs"]
    case.add("反向：绕过禁用点击不发起配对", "不打开配对弹窗、不产生配对请求",
             "before=%s, after=%s" % (before, after), len(after) == before,
             case.capture(c, "03-click-blocked"))

    # 反向：手动输入 8080/80 均被拒绝
    click_text(c, "添加设备", scope_sel=".head-actions", wait=1.0)
    click_text(c, "手动输入 IP 与端口", scope_sel=".modal", wait=0.8)
    set_input(c, "#deviceHost", "192.168.1.57")
    set_input(c, "#devicePort", "8080")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    case.add("反向：手动入口 8080", "提示 HTTP-only 不能配对",
             "提示存在=%s" % ("HTTP-only 不能配对" in body), "HTTP-only 不能配对" in body,
             case.capture(c, "04-manual-8080"))

    set_input(c, "#devicePort", "80")
    c.js("(() => { const f=document.querySelector('.modal form'); if(f) f.requestSubmit(); return true; })()")
    time.sleep(0.5)
    body = state(c)["bodyText"]
    case.add("边界：手动入口 80", "同样拒绝",
             "提示存在=%s" % ("HTTP-only 不能配对" in body), "HTTP-only 不能配对" in body,
             case.capture(c, "05-manual-80"))

    close_dialog(c)
    return case


def t08537(c: Cdp) -> Case:
    """测试通知发送：设置 → 测试通知。"""
    case = Case("T08537", "test-notification")
    navigate(c, "settings")
    st = state(c)
    case.add("设置页渲染", "存在「Windows 本地通知」开关与「测试通知」按钮",
             "按钮=%s" % ("测试通知" in st["buttons"]), "测试通知" in st["buttons"])

    switch = c.js("""
    (() => {
      const s=document.querySelector('.switch[aria-label="Windows 本地通知"]');
      return s ? {checked:s.getAttribute('aria-checked')} : null;
    })()
    """)
    case.add("通知开关初始状态", "开关可读（aria-checked）", "switch=%s" % switch, switch is not None)

    # 确保开启
    if switch and switch.get("checked") != "true":
        c.js("document.querySelector('.switch[aria-label=\"Windows 本地通知\"]').click()")
        time.sleep(0.4)
    audit_before = c.js("(document.body.innerText.match(/导出脱敏审计（(\\d+)）/)||[])[1] || null")
    wait_toast_gone(c)

    r = click_text(c, "测试通知", scope_sel=".settings-card", wait=0.6)
    toast = wait_toast(c, timeout=12.0)
    case.add("正向：开启状态发送测试通知", "提示「已发送 Windows 本地通知。」",
             "click=%s, toast=%s" % (r, toast), "已发送 Windows 本地通知" in toast,
             case.capture(c, "01-notification-ok"))

    # 重复：连续第二次
    wait_toast_gone(c)
    click_text(c, "测试通知", scope_sel=".settings-card", wait=0.6)
    toast2 = wait_toast(c, timeout=12.0)
    case.add("重复：再次发送", "仍发送成功，无报错",
             "toast=%s" % toast2, "已发送 Windows 本地通知" in toast2,
             case.capture(c, "02-notification-repeat"))

    # 反向：关闭通知后发送
    c.js("document.querySelector('.switch[aria-label=\"Windows 本地通知\"]').click()")
    time.sleep(0.4)
    click_text(c, "测试通知", scope_sel=".settings-card", wait=0.6)
    toast3 = wait_toast(c)
    case.add("反向：关闭通知后发送", "提示「系统通知已关闭；事件仍保留在事件中心。」",
             "toast=%s" % toast3, "系统通知已关闭" in toast3,
             case.capture(c, "03-notification-disabled"))

    # 恢复开关，核对审计计数增长（界面计数 slice(0,100) 封顶，达上限后不再增长）
    c.js("document.querySelector('.switch[aria-label=\"Windows 本地通知\"]').click()")
    time.sleep(0.4)
    audit_after = c.js("(document.body.innerText.match(/导出脱敏审计（(\\d+)）/)||[])[1] || null")
    ok_audit = audit_before is not None and audit_after is not None and (
        int(audit_after) > int(audit_before) or int(audit_before) >= 100)
    case.add("审计留痕", "测试通知写入审计（界面计数 +1；计数上限 100 时保持 100）",
             "before=%s, after=%s" % (audit_before, audit_after), ok_audit,
             case.capture(c, "04-audit"))
    return case


def t08538(c: Cdp) -> Case:
    """生成诊断摘要：设置 → 生成诊断摘要。"""
    case = Case("T08538", "diagnostics")
    navigate(c, "settings")
    st = state(c)
    case.add("设置页渲染", "存在「生成诊断摘要」按钮",
             "按钮=%s" % ("生成诊断摘要" in st["buttons"]), "生成诊断摘要" in st["buttons"])

    before = snapshot_downloads(os.path.join(DOWNLOADS, "quietsentry-diagnostics*.txt"))
    wait_toast_gone(c)
    r = click_text(c, "生成诊断摘要", scope_sel=".diagnostics-card", wait=0.6) if \
        c.js("Boolean(document.querySelector('.diagnostics-card'))") else click_text(c, "生成诊断摘要", wait=0.6)
    toast = wait_toast(c, timeout=8.0)
    after, fresh = wait_new_file(os.path.join(DOWNLOADS, "quietsentry-diagnostics*.txt"), before)
    content = open(after, encoding="utf-8").read() if fresh else ""
    case.add("正向：生成脱敏诊断包", "提示已生成并落地 txt 摘要，包含版本/平台/设备信息",
             "click=%s, toast=%s, file=%s" % (r, toast, after),
             fresh and "脱敏诊断包已生成" in toast and "0.1.0" in content,
             case.capture(c, "01-generated"))

    leaked = [w for w in ["pairCode", "token=", "Bearer ", "secret", "Authorization"] if w.lower() in content.lower()]
    case.add("安全：不含凭据/令牌", "诊断摘要不出现配对码值、令牌、Bearer 头；并含「默认排除」声明",
             "leak=%s, 排除声明=%s, 采样=%s" % (leaked, "默认排除" in content, content[:160].replace("\n", " | ")),
             not leaked and "默认排除" in content)

    # 重复：再次生成
    before2 = snapshot_downloads(os.path.join(DOWNLOADS, "quietsentry-diagnostics*.txt"))
    wait_toast_gone(c)
    click_text(c, "生成诊断摘要", wait=0.6)
    toast2 = wait_toast(c, timeout=8.0)
    after2, fresh2 = wait_new_file(os.path.join(DOWNLOADS, "quietsentry-diagnostics*.txt"), before2)
    case.add("重复：再次生成", "第二次同样成功，内容结构一致",
             "toast=%s, file=%s, new=%s" % (toast2, after2, fresh2), fresh2 and "脱敏诊断包已生成" in toast2,
             case.capture(c, "02-repeat"))

    # 边界：设备状态错误码枚举
    err_block = "最近错误码" in content or "recentErrors" in content or "E_DEVICE_OFFLINE" in content
    case.add("边界：覆盖离线/异常设备状态", "诊断摘要包含设备状态或错误码段",
             "errBlock=%s" % err_block, err_block,
             case.capture(c, "03-diagnostics-content"))
    return case


CASES = {
    "T08530": t08530, "T08531": t08531, "T08532": t08532, "T08533": t08533,
    "T08534": t08534, "T08535": t08535, "T08536": t08536, "T08537": t08537,
    "T08538": t08538,
}


def main():
    wanted = [a.upper() for a in sys.argv[1:]] or sorted(CASES)
    c = connect()
    info = state(c)
    if info["firstRun"]:
        print("首次启动门未确认，尝试确认…")
        c.js("""(() => {
          const box=document.querySelector('.first-run-confirm input');
          if(box){ box.click(); }
          const b=[...document.querySelectorAll('.first-run-actions button')].find(x=>x.textContent.includes('确认并进入'));
          if(b) b.click();
          return true;
        })()""")
        time.sleep(1.2)
        info = state(c)
    print("已连接：hash=%s dialogs=%s" % (info["hash"], info["dialogs"]))

    results = {}
    for task in wanted:
        print("\n===== %s =====" % task)
        try:
            case = CASES[task](c)
            results[task] = {"task": task, "name": case.name,
                             "steps": case.steps, "shots": case.shots,
                             "passed": all(s["status"] == "passed" for s in case.steps)}
        except Exception as exc:  # 单条失败不影响后续
            results[task] = {"task": task, "error": repr(exc), "passed": False}
        for s in results[task].get("steps", []):
            print("[%s] %s | 期望=%s | 实际=%s" % (s["status"], s["title"], s["expected"], s["actual"][:200]))
        if "error" in results[task]:
            print("[error]", results[task]["error"])

    out = os.path.join(HERE, "verify-output", "ui-function-suite-%s.json" % time.strftime("%Y%m%d-%H%M%S"))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)
    passed = sum(1 for v in results.values() if v.get("passed"))
    print("\n总结：%d/%d 通过；结果 %s" % (passed, len(results), out))


if __name__ == "__main__":
    main()
