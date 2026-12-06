# Console 真机联调与 PC 端验证（2026-12-05）

## 结论

- **Console release 白屏已定位并修复**：此前用 `cargo build --release` 构建，缺少 Tauri `custom-protocol` 特征，WebView2 实际加载的是开发地址而非内嵌 `dist`。改为 `cargo build --release --features tauri/custom-protocol` 后，窗口正常渲染。
- **真机 MJPEG 拉流已进入 Console UI**：监控页出现 `SM-G9980` 卡片，徽标 `真机实时 · MJPEG`，底栏 `HTTPS · MJPEG 拉流 · 9.5 fps`；事件页出现 `SM-G9980检测到异常声音`，UI Automation 读取到 `真机 普通` 徽标。
- **USB 数据面复验通过**：`/api/status`、`/api/events`、`/api/live?quality=auto` 均使用 USB forward（`127.0.0.1:18446 -> 8080`、`18444 -> 8443`）验证；8 秒 auto 拉流 80 帧，实测 10 fps。
- **2 小时长稳与物理拔插 3 次仍未完成**：12:15 左右 USB 链路再次掉线，`adb` 拒绝连接；设备端 `mode=idle`，2 小时采样中断。T07154 继续保持 `todo`/缺环境，不以短时采样冒充。

## 构建与 UI 缺陷

### 1. release 白屏

- 现象：release 进程和 WebView2 子进程均存在，主窗口纯白；`dist/index.html` 与资源文件存在。
- 原因：`cargo build --release` 未启用 `tauri/custom-protocol`，Tauri 走 dev URL；dev server 未启动即白屏。
- 修复：构建命令改为 `cargo build --release --features tauri/custom-protocol`；正式发布仍以 `npx tauri build` 为准。
- 验证：新产物 `quietsentry-console.exe` 13,894,144 bytes（2026-12-05 12:12），窗口正常渲染五页导航与监控卡片。

### 2. MJPEG 子进程弹出黑窗

- 现象：Console 每次拉流/快照都会弹出一个 `C:\Windows\System32\curl.exe` 控制台窗口，遮挡主窗口。
- 原因：`real_device.rs::curl_command()` 未设置 Windows `CREATE_NO_WINDOW`；GUI 进程无控制台时子进程会新建窗口。
- 修复：在 `curl_command()` 中对 Windows 增加 `creation_flags(CREATE_NO_WINDOW)`；所有 curl 调用（status/events/live/snapshot/pair）复用该入口。
- 验证：重建后 Console 的 live/status/events 子进程均无 `MainWindowTitle`，屏幕不再弹黑窗。

## Console UI 证据

| 文件 | 内容 |
| --- | --- |
| `img-console-live-2026-12-05.png` | 监控页 `SM-G9980`，`真机实时 · MJPEG`，`9.5 fps`，`实时流 · 11:59:33` |
| `img-console-device-2026-12-05.png` | 设备页 `SM-G9980` 在线，`192.168.1.239:8443`，`HTTPS + pin`，`子码流 · MJPEG`，授权 3/5 |
| `img-console-events-2026-12-05.png` | 事件页多条 `SM-G9980检测到异常声音`，最近 12:03:28 |

补充：UI Automation 读取到事件行文本 `真机 普通`，设备角色为 `成员`（Console 身份），Owner 为另一授权身份。

## USB 数据面复验

- 端口转发：
  - `adb -s R5CR716VVEM forward tcp:18444 tcp:8443`
  - `adb -s R5CR716VVEM forward tcp:18446 tcp:8080`
- 有效设备凭据（member token）：`<member-token-已从文档移除>`。**2026-12-05 14:06 更正**：该 token 在 14:04 覆盖安装后仍有效；此前“令牌轮换/401”是测试请求误用了 `Authorization: Basic`，设备端 `/api/status` 只认 `x-auth-token`。改用 `-H 'x-auth-token: …'` 后同一 token 返回 200。**安全处理**：凭据不得写入证据文件；2026-12-06 复核时应用为 23:31 全新安装，`/api/info` 返回 `hasOwner=false`、配对库为空，该旧 member token 已不可用。
- `/api/status`（2026-12-05 12:01 左右）：
  `mode=guard, thermal=0, throttled=false, storageFreeMb≈19.8GB, live=true, watching=1, grants=3`。
- `/api/events?limit=3`：id 80–82，type=sound，`hasClip=true`，`since` 增量正常。
- `/api/live?quality=auto` 8 秒：1,576,472 bytes，80 个 JPEG SOI，boundary 80，**10 fps**；此前 thermal=2 时只有 1 帧缓存帧，说明热降载是当时 0.1 fps 的直接原因，非 auto 逻辑单独导致。

## 设备存储清理

- 发现 App 私有目录 `files/clips` 已有约 **5.3 GB** 测试录像（94 个 61–62 MB 片段，04:47–11:44 连续测试产生），触发设备低存储并自动停止值守（11:44 通知“存储空间不足，已停止值守”）。
- 处理：保留最新 2 个片段，删除 87 个旧测试片段；清理后 `files/clips` 约 93 MB，设备可用空间约 19.8 GB，值守恢复，`thermal=0`。
- 注意：守卫运行期间删除正在写入的当前片段会让 `CaptureService` 触发 `segment_storage_full` 并停止采集；后续清理必须避开活动片段，本次 12:06 的短暂 `idle` 即由此产生。

## 连接泄漏修复（T07198）

- 现象：热降载停帧后 Console 反复重连 `/api/live`，8443 出现大量 `CLOSE_WAIT`，固定 20 线程池被占满，`/api/status` 3 秒超时。
- 修复：`DeviceServer` 改用可伸缩连接池（accept 上限 32）；直播无帧时短超时读探测对端 FIN，立即关闭；空窗上限 15s→5s。新增 `SocketLiveness` 单测。
- 验证：Android 91 个单测全过（14 个测试类），release APK 构建成功；2026-12-05 14:04 已覆盖安装到真机并完成 thermal=2 下 100 次建断：8443 `CLOSE_WAIT=0`、`/api/status` P95=148ms，详见 `docs/evidence/t07198/report-connection-leak-2026-12-05.md`。

## 仍然阻塞

- 12:15 左右 USB ADB 接口再次掉线，`/api/status` 18446 拒绝连接，2 小时采样在 360 s 处终止（该轮采样为过程稿，已清理，结论并入 `docs/11-质量与验证记录.md` §4.1）。
- 物理拔插 3 次、2 小时连续值守未完成；T07154 保持 `todo` 并继续标记缺环境。
- 三路真机并发仍受限于只有一台物理真机，T07197 保留。
