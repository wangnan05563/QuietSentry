import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { dismissBootSplash, installBootSplashWatchdog } from "./bootSplash";
import { beginColdStart, finishColdStart, markColdStart } from "./monitor/runtimeBridge";
import "./styles.css";

beginColdStart();
markColdStart("processStart");
markColdStart("windowCreated");

// 先挂兜底，再渲染：即使下面抛错，过渡层也不会把界面永久盖住。
installBootSplashWatchdog();

const root = document.getElementById("root");

if (!root) {
  throw new Error("Missing #root element");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// 双 rAF：第一帧交给 React 提交 DOM，第二帧说明主界面已经画出来了，再淡出过渡层。
// 窗口被遮挡或最小化时系统会节流 rAF，所以再用一个兜底定时器，不让过渡层久留。
const releaseSplash = () => {
  dismissBootSplash();
  markColdStart("firstPaint");
  markColdStart("overviewInteractive");
  finishColdStart();
};
requestAnimationFrame(() => {
  markColdStart("firstPaint");
  requestAnimationFrame(releaseSplash);
});
window.setTimeout(releaseSplash, 1500);
