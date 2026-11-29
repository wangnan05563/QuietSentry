// 通过 Edge/WebView2 的 CDP 测量 100 次交互反馈、100 次事件可见延迟，并做 44px/可访问名称/Tab 顺序审计。
// 用法: node scripts/measure-interactions.mjs --port 9223 --out verify-output/T06735-interactions.json
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(getArg("port", "9223"));
const outPath = getArg("out", "verify-output/T06735-interactions.json");

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find((t) => t.type === "page" && t.url.includes("1421")) ?? targets.find((t) => t.type === "page");
if (!target) throw new Error("no page target");

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let nextId = 1;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  }
});
function send(method, params = {}) {
  const id = nextId++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + " " + (result.exceptionDetails.exception?.description ?? ""));
  return result.result.value;
}

await send("Page.bringToFront");
try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch {}
try { await send("Page.setWebLifecycleState", { state: "active" }); } catch {}
const measured = await evaluate(`(async () => {
  const consent = document.querySelector('.first-run-confirm input[type="checkbox"]');
  if (consent && !consent.checked) {
    consent.click();
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  const gate = [...document.querySelectorAll('button')].find((button) => button.innerText.includes('确认并进入工作台'));
  if (gate && !gate.disabled) {
    gate.click();
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  const bridge = window.__QUIETSENTRY_PERF__;
  if (!bridge) return { error: 'performance bridge missing' };
  await new Promise((resolve) => setTimeout(resolve, 3000));
  for (let i = 0; i < 10; i += 1) {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  bridge.reset();
  const raf = () => new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, 60);
    requestAnimationFrame(() => { if (!settled) { settled = true; clearTimeout(timer); resolve(true); } });
  });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let frames = 0;
  for (let i = 0; i < 100; i += 1) {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }));
    if (await raf()) frames += 1;
    await sleep(10);
  }
  for (let i = 0; i < 100; i += 1) {
    const receivedAt = Date.now();
    const event = {
      id: 900000 + i,
      type: i % 2 === 0 ? 'motion' : 'person',
      title: '性能注入事件 ' + i,
      deviceId: 1,
      occurredAt: new Date().toISOString(),
      confidence: 0.9,
      locked: false,
      read: false,
      clipAvailable: false,
      prevSeconds: 5,
    };
    window.dispatchEvent(new CustomEvent('quietsentry:event-ingest', { detail: { event, receivedAt } }));
    if (await raf()) frames += 1;
    await sleep(10);
  }
  await sleep(200);
  const report = bridge.report();
  report.framesObserved = frames;
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const nameOf = (el) => (
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    el.getAttribute('placeholder') ||
    [...(el.labels ?? [])].map((label) => label.innerText).join(' ') ||
    el.innerText ||
    ''
  ).trim().slice(0, 60);
  const controls = [...document.querySelectorAll('button, input, a[href], select, textarea, [role="button"]')].filter(visible);
  const small = controls
    .map((el) => {
      const target = el.matches('input[type="checkbox"], input[type="radio"]') ? (el.closest('label') ?? el) : el;
      const r = target.getBoundingClientRect();
      return { name: nameOf(el), id: el.id, w: Math.round(r.width), h: Math.round(r.height) };
    })
    .filter((x) => x.w < 44 || x.h < 44);
  const unnamed = controls.map((el) => ({ id: el.id, tag: el.tagName, name: nameOf(el) })).filter((x) => !x.name);
  return { report, controls: controls.length, small, unnamed };
})()`);
if (measured.error) throw new Error(measured.error);

await evaluate(`(() => { document.body.focus(); window.focus(); return true; })()`);
const tabStops = [];
for (let i = 0; i < 20; i += 1) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  const focus = await evaluate(`(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      id: el.id,
      name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').trim().slice(0, 60),
      visible: rect.width > 0 && rect.height > 0,
      outline: style.outlineStyle + ' ' + style.outlineWidth,
    };
  })()`);
  if (focus) tabStops.push(focus);
}

const result = {
  generatedAt: new Date().toISOString(),
  mode: "Edge/CDP on Vite preview build",
  feedback: measured.report.feedback,
  event: measured.report.event,
  nfr09Pass: measured.report.feedback.count === 100 && measured.report.feedback.p95 <= 100 && measured.report.feedback.max <= 300,
  nfr07Pass: measured.report.event.count === 100 && measured.report.event.p95 <= 2000 && measured.report.event.max <= 3000,
  nfr14: {
    controls: measured.controls,
    below44px: measured.small,
    missingAccessibleName: measured.unnamed,
    tabStops,
  },
};
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
socket.close();
