# T08569 真机接入与实时链路冒烟（2026-12-07）

## 结论

SM-G9980 真机已接入，Console 完成 Owner 配对，实时快照、事件增量与设备状态链路均打通。但 T08569 要求的「全量 P0 功能验收」仍未通过：本机没有真实 VLM/LLM 服务，AI-FR-04/05/06 无法执行；事件详情的「片段回放」仍是演示进度条，不是真实 MP4 播放。因此任务保留未验证，不把「真机已连上」当成全量验收通过。

## 环境

- 真机：Samsung SM-G9980，Android 15（API 35），App `0.1.0-20261203.2`
- 地址：`192.168.1.239`，HTTP `8080`，HTTPS `8443`
- Console：`0.1.0-20261203.2`，Windows，Tauri 2 + React + Rust core
- 连接方式：同一局域网，Console 手动添加设备 + 设备配对码

## 已验证

### 1. 真机与配对

- `adb devices` 识别到 `SM-G9980`，设备已解锁、App 已安装。
- 设备 `/api/info`：`hasOwner=true`、`mode=guard`、`frameCached=true`；未打开观看端时 `live=false`，符合按需拉流口径。
- Console 监控页显示 `SM-G9980 · 192.168.1.239:8443 · 在线 · 所有者`，指纹已核对；在线设备 `1/1`。

![Console 真机在线](console-real-device-2026-12-07.png)

### 2. 实时画面与事件

- Console 实时快照时间持续更新（截图 20:41:44，1 fps），设备卡片状态为「实时快照 · guard」。
- 今日事件 4 条，最新 `SM-G9980检测到移动 20:37:20`，置信度 100%，来源「真机」。
- 设备侧值守 17 分 27 秒、已生成 34 个分片，最近事件「运动 · 已留存」；无 App 崩溃日志。

![真机值守状态](device-guard-2026-12-07.png)

### 3. 真机片段确实可读

直接使用 Console 保存的配对令牌查询设备：

- 事件 `206`：`2026-12-07 20:37:20`，`hasClip=true`，`clipOffsetMs=15254`
- `GET /api/clip?id=206&part=main`（Range `bytes=0-31`）：`206 Partial Content`，`Content-Type: video/mp4`，`Content-Range: bytes 0-31/45612290`，文件头 `....ftypmp42`，是有效 MP4。

这说明设备端片段和 Range 下载都正常。

### 4. 发现并修复一个真实缺陷：Console 片段状态会永久停在「不可用」

Console 事件详情对事件 206 显示「片段不可用」，但设备端已 `hasClip=true` 且 MP4 可读。原因是事件轮询只请求 `occurredAt > cursor` 的增量：事件首次入库时还没有挂上分片，之后分片收尾回填 `hasClip`，但该事件已落在游标之前，再也不会被拉取，UI 便一直保留 `clipAvailable=false`。

修复：

- `console/src/realDeviceEvents.ts` 新增 `eventRefreshSince`，每轮回看最近 2 分钟，再按 `remoteId` 合并刷新 `clipAvailable`。
- `console/src/App.tsx` 的 3 秒事件轮询改用该回看窗口。
- `console/src/realDeviceEvents.test.ts` 新增 2 个用例：分片晚回填后刷新 `clipAvailable`，以及回看窗口边界。
- `npx vitest run`：45 个文件 / 261 项全通过；`npx tsc -b` 0 错误。

该修复只解决「状态陈旧」，不改变片段本身；下一次安装包验收应确认事件详情从「片段不可用」变为可播放清单。

## 未通过 / 仍未验证

1. **真实 AI 推理未执行**：本机没有 VLM/LLM 服务，`开启 AI 值守` 仍为关闭态；AI-FR-04/05/06、T08551、T08565、T08567 均无法做真实判定。
2. **事件回放不是真播放**：事件详情在 `clipAvailable=true` 时只有「演示片段回放」进度条，没有 `<video>` 或真实 MP4 播放；`clip-segments` 只展示拼接清单。这不满足「回看片段」的完整体验，需单独立项。
3. **全量 P0 未覆盖**：场景创建、告警分级、对话边界、模型切换只完成了部分静态/单测覆盖，未在真机 + 真实模型链路上逐项执行。
4. **设备已回到待机**：验收过程中 App 进程重启后回到「待机」；值守状态是否应自动恢复未在本次判定，避免把隐私取舍误判成缺陷。

## 判定

- T08569：保持 `todo + verified=false`，标题去掉「缺环境」中的真机部分，改为「真机已接入，待模型与全量验收」。
- 新增派生项：T08607（Console 事件详情接入真实片段播放）。
- 证据：本目录截图 + 上述 API 实测；片段状态修复随代码提交。

## 证据文件

- `console-real-device-2026-12-07.png`：Console 1/1 在线、Owner、实时快照、4 条事件
- `device-guard-2026-12-07.png`：真机值守 17:27、34 个分片、最近事件已留存
- `event-clip-stale-2026-12-07.png`：Console 事件 206 显示「片段不可用」（修复前）
