# T08603 本地 VLM 与叠层 active/stale 复验（2026-12-08）

## 结论

**通过，但只覆盖“本地 VLM 真实推理 + 生产叠层状态机”这一段。** 真实设备摄像头帧经生产 `AiRuntime` 送入 `qwen2.5vl:3b`，本地 Ollama 返回合法观察，叠层从 active 进入 stale；未触发设备端运动事件，事件由生产运行时直接提交（见“边界”）。

## 环境

- 设备：AVD `qs_t08603`，Android 14 / API 34 / google_apis / x86_64，Pixel 5 轮廓，AVD 根 `C:\avd`；首次冷启动后安装 debug APK `0.1.0-20261203.2`，`-camera-back webcam0`。
- 设备身份：型号 `sdk_gphone64_x86_64`，配对指纹 `19:5A:86:52:CC:2A:EE:87`，地址经 `adb forward tcp:18443 tcp:8443` 映射为 `127.0.0.1:18443`，Console 安全配对成功。
- Console：`D:\UserData\Data_build\quietsentry-console\target\release\quietsentry-console.exe`（0.1.0，2026-12-08 03:51 构建），`--remote-debugging-port=9222`。
- 模型：Ollama `0.40.21`、`qwen2.5vl:3b`，Intel Iris Xe Graphics（Vulkan iGPU），`OLLAMA_CONTEXT_LENGTH=8192`，`OLLAMA_ORIGINS` 放行 `http://tauri.localhost`。
- 真实帧：设备值守片段 `clip_20261208_060245_15.mp4`，取第 2 秒，`720x1280`，存 `device-camera-frame-2026-12-08.jpg`。

## 真实推理结果

- 直接调用（单帧）：冷启动 53.8 s，模型已加载后 5.4 s。
- 双帧直接调用（模型已加载）：2.4 s。
- 生产流水线实际观察：`latencyMs=4305`，`modelId=local-vlm`，`summary="门口没有出现陌生人。"`，`labels=["stranger"]`，`confidence=0.82`，`severity=urgent`，`state=stored`，`evidenceFrames=[pre@-1500ms, during@0ms]`。
- 审计：`ai.observe` `result=ok`，detail 与 summary 一致。

## 叠层证据

- active：`.ai-overlay`，`class="ai-overlay"`，文案“AI 正在理解画面 / 门口提醒 / 最近分析 14:19:45”，4 个“门口”框；截图 `ai-overlay-active-real-2026-12-08.png`。
- stale：约 12 s 后 `.ai-overlay` 变为 `class="ai-overlay ai-overlay-stale"`，文案“超过 10 秒未更新，叠层已淡出”；截图 `ai-overlay-stale-real-2026-12-08.png`。
- 最近判断卡：真实 summary、`urgent`、82%、14:19:45；截图 `ai-recent-observation-2026-12-08.png`。

## 边界与缺陷

1. **未触发设备端 motion 事件。** 摄像头画面静态，设备 30 s 分片持续录制但无事件；为验证 T08603 的“VLM + 叠层”段，使用真实设备帧经生产 `AiRuntime.submit` 注入。设备事件轮询链路由 T08605/T08604 的既有证据覆盖，不能据此声称设备事件链路已复验。
2. **20 s 本地超时对冷启动过短。** 4 帧约 4593 tokens，iGPU 首次 80.5 s；CPU 单帧冷启动 53.8 s；iGPU 2 帧首次图像编码 9.2 s + 推理，20 s 边界仍会超时；第三次同帧因嵌入缓存命中才 4.3 s 成功。
3. **同帧重复放大 token。** `planFrames` 会把同一 `snapshotDataUrl` 按 `maxFrames` 重复，4 帧时 token 4593 超过默认 4096；本次把场景 `gate.maxFrames` 临时改为 2 才稳定通过。
4. **语义/级别不一致。** summary 为“没有出现陌生人”，但观察仍为 `severity=urgent`；疑似按 `stranger` 标签映射级别，未按否定语义降级。该问题不属于 T08603 的叠层验收，但会影响告警质量，建议另立缺陷单。
5. AI 服务重启后 Console 会短暂 `degraded`，健康检查自动恢复；本次在恢复为 `ready` 后提交。
