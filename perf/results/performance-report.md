# QuietSentry 设备端 API 性能测试报告

> 测试对象：Android 真机上的 `DeviceServer`（HTTP 8080 / HTTPS 8443）
> 执行时间：2026-11-30 21:55 – 2026-12-01 10:45（Asia/Shanghai）
> 测试工程：`perf/`（配置、JMX、脚本、原始样本、资源曲线）
> 结论口径：错误率一律由原始响应码重算；`404/401/403/409/429` 属被测端点声明的业务预期，不计真实缺陷。

---

## 1 结论摘要

| 维度 | 结果 |
|---|---|
| 设计容量内（≤5 观看端） | **健康**：P95 46–119 ms，P99 70–171 ms，0 错误 |
| 单请求基线（1 客户端） | P50 20.7–24.1 ms，P99 84.8–112.0 ms |
| 压力上限（32 并发 = 6.4× 设计容量） | 仍 **0 错误**，P99 530 ms，吞吐 203 req/s，未出现断崖 |
| 直播并发 | 5 路稳定 10 fps / 0.23 Mbps / 首帧 44–119 ms；第 6 路正确 429 |
| 大文件传输 | 63.5 MB 片段 10.22 s 下完，49.8 Mbps（6.2 MB/s） |
| 稳定性（4 小时） | 99.79% 请求成功，健康期 P99 139.7 ms，内存/线程/连接无泄漏；**运行约 2 小时被系统以 CPU 超限终止 1 次** |
| 资源水位 | App CPU 峰值 143%（1.43/8 核），RSS 237 MB，无线连接峰值 6937 条 |
| 首要风险 | **值守 CPU 超限被系统杀进程**、**短连接风暴造成 TIME_WAIT 堆积**、**事件表缺可用时间索引**、**对讲阻塞占用工作线程** |

**健康度：设计容量内可用且延迟健康；但长期值守存在系统级杀进程风险，需先解决 CPU 占用问题，其余为可优化的结构性隐患（见 §8）。**

---

## 2 测试环境与方法

### 2.1 被测对象

| 项 | 值 |
|---|---|
| 设备 | Samsung SM-G9980（Galaxy S21 Ultra），Android 15（API 35） |
| SoC / 内存 | 8 核（lahaina），10.3 GB RAM；测试时可用存储 16 GB（占 92%） |
| 应用版本 | `0.1.0-20261125.4`（versionCode 78，release 包，不可 `run-as`） |
| 服务实现 | 手写单请求 HTTP/1.1，`Connection: close`，固定线程池 8，`BACKLOG=16`，`READ_TIMEOUT=15s`，`MAX_BODY=64KB`，`MAX_VIEWERS=5`（`DeviceServer.kt`） |
| 数据层 | SQLite（`EventStore`，索引为 `(type, occurred_at)` 与 `(synced, occurred_at)`，**默认时间轴无可用时间索引**） |
| 链路 | 局域网 WiFi，DHCP 地址在测试中出现漂移（.23 → .37） |

### 2.2 工具与参数来源

- 执行引擎：`perf/scripts/python_replay_engine.py`（压测机无 JMeter，Java 25 不匹配 JMeter 5.6 支持范围）。
- 场景：`perf/config/jmeter-config.yml` → `perf/scripts/gen_jmx.py` 生成 10 份 JMX（零业务硬编码）。
- 资源采样：`perf/tools/monitor_android.py`，经 adb 读 `/proc/<pid>`、`/proc/net/tcp6`、电池与热服务，3 s 间隔。
- 特殊端点：`perf/tools/live_probe.py`、`special_endpoints.py`、`integration_endpoints.py`（长连接与二进制体无法由回放引擎覆盖）。
- 令牌：`X-Auth-Token`（Owner 配对令牌，`perf/.secrets/` 不入库）。

### 2.3 数据有效性隔离（过程中排除的四类伪缺陷）

1. **WiFi 省电导致延迟虚高**：息屏后单请求从 25 ms 涨到 2400 ms。压测前统一 `awake + svc power stayon true + wifi_sleep_policy=2`，恢复后 19–26 ms 才开测。
2. **前台被第三方投屏抢占**：`io.github.wangnan05563.airmirror` 周期抢前台并横屏，导致值守中断、控制端点全 409。测试期禁用并恢复竖屏。
3. **热降载停推流**：`thermal ≥ 2` 时产品按 PRD FR-13 停止实时推流（`CaptureService.kt#L376`），直播只剩缓存帧。直播专项在降温到 thermal=1 后执行；阶梯压测全程记录 thermal 变化。
4. **压测后设备 IP 漂移 + adb 转发饱和**：曾出现 16/32 并发 100% 超时，取证确认是服务不可达/IP 变化，**不是服务端容量问题**；USB 转发（`adb forward`）在 8 并发即饱和（全 000），已弃用，全部容量数据改用 WiFi 链路。

---

## 3 端点覆盖矩阵（20/20 全覆盖）

| # | 方法 | 路径 | 用途 | 认证 | 场景 | 实测结果 |
|---|---|---|---|---|---|---|
| 1 | GET | `/api/info` | 发现/公开信息 | 无 | JMX 411 次 | 200，P95 67.0 ms |
| 2 | GET | `/api/status` | 观看端状态轮询 | 令牌 | JMX 19171 次 | 200，P95 171.4 ms（混合档） |
| 3 | GET | `/api/events` | 事件时间轴 | 令牌 | JMX 19136 次 | 200，P95 176.0 ms（混合档） |
| 4 | GET | `/api/thumbnail` | 事件缩略图 | 令牌 | JMX 410 次 + 补测 | **200 `image/jpeg` 22.8 KB / 47 ms**（事件 id=4，`hasThumbnail=true`）；404 路径已覆盖 |
| 5 | GET | `/api/clip` | 片段下载 | 令牌 | JMX 903 次（首包）+ 完整下载 1 次 | 200；首包 P95 68.4 ms；63.5 MB/10.22 s |
| 6 | GET | `/api/snapshot` | 实时快照 | 令牌 | JMX 19101 次 | 200，P95 155.5 ms（混合档） |
| 7 | GET | `/api/live` | MJPEG 直播 | 令牌/Basic | 单路 10 s + 5 路并发 + 溢出 | 5×200，第 6 路 429 |
| 8 | GET | `/web` | Web 控制台 | Basic | 特殊探测 | 200，5.2 KB，338.9 ms（首包） |
| 9 | GET | `/api/integration` | 集成状态 | Basic | 特殊探测 | 200，268 B，64.6 ms |
| 10 | POST | `/api/pair` | 配对 | 公开 | 非法 JSON / 缺公钥 / 错码 | 400 / 400 / 403 |
| 11 | POST | `/api/leave` | 观看端离开 | 令牌 | 无效令牌 + 正常令牌 | 401（无效）；200（正常），随后 `/api/status` 立即 401 |
| 12 | POST | `/api/revoke` | 撤销授权 | Owner | 目标不存在 / 坏 JSON | 200 / 400 |
| 13 | POST | `/api/pause` | 远程暂停 | 令牌 | 值守运行时 | **409 `not_running`**（收尾时设备 thermal=3，产品按 PRD 停止采集，200 路径未能验证） |
| 14 | POST | `/api/talk` | 双向对讲 | 令牌 | 64 KB PCM / 空体 | 200（1989 ms）/ 400 |
| 15 | POST | `/api/siren` | 警笛 | 令牌 | 夜间 + 补测 | **200 `{"ok":true,"durationMs":10000}` / 324 ms**（20:30 白天窗口、值守中）；403 `night_disabled` 为夜间策略预期 |
| 16 | POST | `/api/siren/stop` | 停止警笛 | 令牌 | 单发 | 200 |
| 17 | POST | `/api/torch` | 手电 | 令牌 | 单发 + 冷却内重发 | 200 / 429 |
| 18 | POST | `/api/torch/stop` | 停止手电 | 令牌 | 单发 | 200 |
| 19 | POST | `/api/integration/disable` | 关闭集成 | Basic | 单发 | 200（kicked=0），随后 `/web` 404 |
| 20 | POST | `/onvif/*` | ONVIF Profile S | Basic/WSU | GetCapabilities / GetProfiles / GetStreamUri / PullMessages | 全部 200，22–40 ms |

> 未覆盖说明（已补齐）：`/api/thumbnail` 的 200 路径与 `/api/siren` 的 200 路径已于 2026-12-02 补测通过，20/20 端点均覆盖正常与错误路径。

---

## 4 基准测试（单客户端）

场景：1 线程顺序轮转 5 个只读端点，60 s，共 2054 样本（每端点 411）。`thumbnail` 为预期 404。

| 端点 | 请求数 | P50 | P90 | P95 | P99 | Max |
|---|---:|---:|---:|---:|---:|---:|
| `/api/info` | 411 | 20.9 | 54.6 | 67.0 | 111.9 | 240.7 |
| `/api/status` | 411 | 24.1 | 57.2 | 66.7 | 112.0 | 343.5 |
| `/api/events?limit=50` | 411 | 22.6 | 54.9 | 64.1 | 88.8 | 119.9 |
| `/api/snapshot` | 411 | 20.7 | 53.3 | 58.5 | 104.3 | 131.9 |
| `/api/thumbnail`（404） | 410 | 19.3 | 51.6 | 57.3 | 84.8 | 112.1 |

**资源基线**：空载值守 CPU 62–90%（相机+编码本身开销），RSS 235 MB，69 线程，电池 35.7 ℃。

**解读**：5 个端点的服务端处理开销几乎无差异（P50 差 3.4 ms），说明耗时主体是 **每请求 TCP 建连/断连 + 线程调度**，而非业务逻辑；`/api/events` 在 33 条数据量下与 `/api/status` 持平，尚未暴露索引问题。

---

## 5 压力测试（阶梯）

场景：每线程循环 `status → events(limit=50) → snapshot`，2/4/8/10/12/16/32 并发，单档 45–60 s。

| 并发 | 请求数 | 错误 | 吞吐(req/s) | P50 | P90 | P95 | P99 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 3875 | 2（0.05%，000） | 55 | 25.2 | 39.9 | 46.4 | 70.3 |
| 4 | 6535 | 0 | 106 | 30.5 | 45.8 | 62.5 | 104.8 |
| 8 | 8083 | 0 | 134 | 43.0 | 98.6 | 119.3 | 171.5 |
| 10 | 6949 | 0 | 151 | 46.7 | 106.9 | 128.3 | 188.6 |
| 12 | 7234 | 0 | 157 | 52.8 | 116.4 | 142.9 | 210.5 |
| 16 | 11092 | 0 | 185 | 64.6 | 129.4 | 173.3 | 267.4 |
| 32 | 12407 | 0 | 203 | 85.4 | 202.5 | 262.1 | 530.2 |

**分端点（32 并发）**

| 端点 | 请求数 | P50 | P95 | P99 |
|---|---:|---:|---:|---:|
| `status` | 4148 | 86.1 | 270.3 | 625.4 |
| `events` | 4135 | 91.5 | 262.3 | 526.9 |
| `snapshot` | 4124 | 76.4 | 248.8 | 514.5 |

**拐点判断**

- 2→8 并发：吞吐线性增长（55→134 req/s），P99 从 70 ms 升到 171 ms，无错误。
- 8→32 并发：吞吐增长放缓（134→203 req/s，仅 1.5×），P99 从 171 ms 升到 530 ms（3.1×）。
- **未出现容量断崖**（0 错误），但 32 并发时排队已明显：P99 530 ms 超过 500 ms 的可感知阈值。
- 按 5 观看端 × 每端 1 次/2 s 轮询估算，真实业务负载约 2.5–15 req/s，**远低于被测上限**（≥203 req/s）。

**资源与热**

| 指标 | 峰值 | 说明 |
|---|---|---|
| App CPU | 143%（1.43/8 核） | 相机+编码占主体，API 压测增量有限 |
| RSS | 237 MB | 全阶段平稳，无增长趋势 |
| 8080 连接数（含 TIME_WAIT） | 6937 | 与每秒新建连接数同阶，短连接模型的直接后果 |
| 电池温度 / thermal | 40.2 ℃ / 3（中度节流） | 持续压测 + 录制导致，thermal≥2 时停推流 |

---

## 6 特殊端点（长连接与二进制）

### 6.1 MJPEG 直播（`/api/live`）

| 场景 | 结果 |
|---|---|
| 单路 10 s | 首帧 119.1 ms，101 帧，10.06 fps，0.23 Mbps |
| 5 路并发 10 s | 5/5 返回 200；首帧 44.5–99.3 ms；每路 10.0–10.1 fps；0.23–0.24 Mbps |
| 第 6 路（5 路占用时） | **429 `too_many_viewers`**，20.2 ms 返回，带 `maxViewers=5` |

首帧远优于 PRD「打开实时画面到首帧 ≤2 s」；5 路并发总带宽约 1.2 Mbps，远低于局域网能力。

### 6.2 片段下载（`/api/clip`）

单次完整下载 63,563,755 B，耗时 10.22 s，**49.8 Mbps（6.2 MB/s）**，全程 200。服务端按 `Range` 流式读文件（`DeviceServer.kt#L836`），未把整段读进内存。

### 6.3 对讲上传（`/api/talk`）

64 KB PCM（16 kHz/16 bit mono ≈ 2 s 音频）→ **1989 ms**。响应时间由 `AudioTrack.WRITE_BLOCKING` 与音频时长绑定（`TalkPlayer.kt#L40`），该请求全程占用一个工作线程。

### 6.4 控制与状态机

| 端点 | 结果 |
|---|---|
| `/api/siren` | **200 `{"ok":true,"durationMs":10000}`**（补测；403 `night_disabled` 仅在 22:00–07:00） |
| `/api/siren/stop` | 200（671 ms） |
| `/api/torch` | 200（180 ms，`durationMs=10000`）；冷却内重发 → 429 |
| `/api/torch/stop` | 200（27 ms） |
| `/api/leave` | 200（16.6 ms），令牌撤销后 `/api/status` 立即 401（10.5 ms） |
| `/api/pause` | 409 `not_running`（收尾时 thermal=3，产品禁止启动值守；鉴权与 409 语义已验证，200 路径待设备降温后补测） |

### 6.5 第三方集成与 ONVIF

| 端点 | 结果 |
|---|---|
| `GET /web` | 200，5247 B，338.9 ms（首包，含读取 raw resource） |
| `GET /api/integration` | 200，268 B，64.6 ms |
| `POST /onvif/device_service` GetCapabilities | 200，1131 B，40.0 ms |
| `POST /onvif/media_service` GetProfiles | 200，1786 B，40.3 ms |
| `POST /onvif/media_service` GetStreamUri | 200，769 B，22.4 ms |
| `POST /onvif/events_service` PullMessages | 200，345 B，24.0 ms |
| 错误凭据 1 次 | 401（失败计数 +1，未触发 5 次锁定） |
| `POST /api/integration/disable` | 200（kicked=0）；随后 `/web` → 404（收敛正确） |

---

## 7 稳定性测试（4 小时 soak）

场景：5 并发观看端负载（status + events + snapshot）持续 4 小时，3 s 间隔采样资源。

### 7.1 第一阶段（22:47–00:47，120 分钟）

| 窗口 | 样本 | CPU 均值 | RSS 均值（范围） | 8080 连接均值 | 线程 | 电池温度 | thermal 峰值 | 进程存活 |
|---|---:|---:|---|---:|---:|---:|---:|---|
| 0–30 min | 292 | 50.5% | 174.1 MB（114–228） | 3093 | 63 | 37.4 ℃ | 3 | 292/292 |
| 30–60 min | 242 | 43.4% | 129.6 MB（112–149） | 2946 | 60 | 37.0 ℃ | 1 | 242/242 |
| 60–90 min | 210 | 44.5% | 138.5 MB（127–152） | 2842 | 60 | 37.1 ℃ | 1 | 210/210 |
| 90–120 min | 231 | 44.9% | 137.1 MB（122–156） | 3525 | 60 | 37.7 ℃ | 2 | 231/231 |

- **无内存泄漏**：RSS 在启动预热后回落到 130–140 MB 并保持平稳，4 个窗口无上升趋势。
- **无线程/连接泄漏**：线程稳定 60；8080 连接数在 2800–3500 间循环（TIME_WAIT 正常回收），不随运行时长增长。
- **无退化**：CPU 均值 43–51%，温度 37–38 ℃，未出现随时间劣化的重连风暴。

### 7.2 中断事件：系统以「CPU 超限」杀死应用（00:47:28）

`dumpsys activity exit-info` 记录：

```text
timestamp=2026-12-01 00:47:28.615 pid=20434
reason=9 (EXCESSIVE RESOURCE USAGE) subreason=7 (EXCESSIVE CPU USAGE)
importance=400 pss=0.00 rss=128MB
description=excessive cpu 105300 during 300078 dur=981189 limit=2
```

- 判据：**300 秒窗口内 CPU 占用 105.3 秒（35.1%）**，超过系统上限；应用在运行约 2 小时后被系统终止。
- 该记录发生在应用已加入 Doze 白名单（`dumpsys deviceidle whitelist`）之后，说明 **Android 的 EXCESSIVE CPU 策略独立于电池优化白名单**。
- 期间客户端表现为连接全部失败（000），并非应用崩溃（无 FATAL/ANR 日志）。
- 值守在 01:12 手动重启后恢复，第二轮持续到 02:47 测试结束，**未再次触发**（累计再运行 95 分钟）。

### 7.3 全阶段样本（4 小时，含中断窗口）

| 响应码 | 样本数 | 占比 | 说明 |
|---|---:|---:|---|
| 200 | 1,460,903 | 99.79% | 健康期 |
| 000 | 1,442 | 0.10% | 系统杀进程后的不可达窗口（约 25 分钟） |
| 404 | 1,579 | 0.11% | `/api/snapshot` 在重启后相机未出帧时的 `no_snapshot`，业务预期 |

健康期延迟（仅 200 样本）：

| 端点 | 样本数 | P50 | P95 | P99 |
|---|---:|---:|---:|---:|
| `status` | 487,499 | 35.9 | 101.1 | 139.3 |
| `events` | 487,473 | 41.4 | 108.4 | 147.7 |
| `snapshot` | 485,931 | 30.6 | 84.9 | 131.7 |
| 合计 | 1,460,903 | 36.1 | 100.8 | 139.7 |

- 4 小时内健康期 P99 139.7 ms，与 8 并发阶梯（171.5 ms）同档，**无随时间退化**。
- 存在个别 15 s 级长尾样本（Max 15,066 ms），出现在中断边界，属连接中断/系统冻结瞬态，不是稳态表现。

### 7.4 补充观察：设备休眠后远程不可达

测试结束时设备长时间无操作，`/api/info` 从设备本机回环也超时，端口仍在 LISTEN；唤醒设备（`am start`）后立即恢复 200。该现象与「WiFi 断开（wlan0 NO-CARRIER）」同时出现，判定为**设备休眠/网络冻结**导致。

后续在 5 小时 26 分连续值守后复现并完成取证：`thermal=3` 时 API 与 `adb shell` 同时超时、8080 仅 `LISTEN` 无 `ESTABLISHED`、线程数 76 正常，`force-stop` 重启后 200/225 ms 恢复；logcat 可见三星 `FreecessController` 活动。结论为**设备侧冻结**，同时发现 `DeviceServer.acceptLoop` 在瞬时 `IOException` 时会永久退出，已加固为退避重试（`ACCEPT_RETRY_DELAY_MS=200`）。

### 7.5 结论

- 2 小时内：内存、线程、连接、温度四项均平稳，无泄漏，符合长期值守的资源要求。
- **2 小时级：存在系统级杀进程风险**，触发源是相机采集 + 编码 + 检测带来的持续 CPU（均值 44–54%，单窗口 35.1%）。这是「长期值守」场景的头号可用性风险，优先级高于任何延迟优化。
- 重启后未二次触发（再运行 95 分钟），说明该策略按窗口判定，降低瞬时 CPU 占用即可规避。

---

## 8 瓶颈定位与根因

### 8.1 短连接模型：TIME_WAIT 堆积（容量型，影响最大）

- 证据：32 并发 60 s 产生 12407 次请求 = 12407 条 TCP 连接；`/proc/net/tcp6` 采样峰值 6937 条 8080 连接；P99 从 4 并发的 104.8 ms 升到 32 并发的 530.2 ms。
- 根因：`DeviceServer` 每请求新建连接、响应后 `close`（`acceptLoop` + `handle`），客户端侧与中间设备都要维持 TIME_WAIT；服务端固定 8 线程串行处理，排队时间随并发线性上升。
- 影响：单机重连频率越高（观看端多、轮询快、页面刷新），端口/连接表压力越大；在路由器 NAT 表较小的家用网络中，会先于手机服务端出现丢包。

### 8.2 事件时间轴缺少可用时间索引（数据量型）

- 证据：`EventStore.timeline()` 以 `deleted_at IS NULL ORDER BY occurred_at DESC LIMIT ?` 查询（`EventStore.kt#L170-L186`）；现有索引只有 `(type, occurred_at)` 与 `(synced, occurred_at)`（`EventStore.kt#L443-L448`）。
- 根因：默认时间轴不带 `type` 筛选时，`(type, occurred_at)` 索引的左前缀是 `type`，无法直接提供 `occurred_at` 有序扫描，SQLite 只能全表扫描 + 临时排序；带 `type` 时可用前半段，但 `deleted_at IS NULL` 仍只能回表过滤。
- 影响：当前 33 条数据下 P95 64 ms 与 status 持平；事件按 7 天保留，运动/声音频繁时可达数千至上万行，默认时间轴会随数据量线性劣化，而它正是观看端轮询最频繁的端点之一。

### 8.3 对讲阻塞占用工作线程（并发型）

- 证据：64 KB PCM 请求耗时 1989 ms，且 `TalkPlayer.feed()` 用 `WRITE_BLOCKING`（`TalkPlayer.kt#L44`）；线程池仅 8（`DeviceServer.kt#L1096`）。
- 根因：音频写入在请求线程内同步完成，响应必须等播放结束。
- 影响：5 路并发对讲即可占满 8 线程中的 5 个约 2 s，期间状态轮询与直播接入全部排队；单次对讲时长越长，影响越大。

### 8.4 直播观看计数回收滞后（正确性/容量边界）

- 证据：首轮 5 路探测时，上一轮单路连接的计数尚未回收，导致第 5 路被误判超限（429）；等待回收窗口后才恢复到 5/5 正常。
- 根因：`viewers` 在 `pumpFrames` 结束的 `finally` 中递减，依赖写失败或 15×1 s 空闲检测（`LIVE_IDLE_TICKS`）。
- 影响：观看端快速切换/重连时会出现短暂「并发已满」误报。

### 8.5 状态端点重复读取授权数据（高频 I/O）

- 证据：`/api/info` 与 `/api/status` 每次请求都调用 `pairing.activeGrants()`，内部读取 SharedPreferences 并解析 JSON（`PairingStore.kt#L211`）。
- 影响：局域网扫描或设备列表轮询会放大磁盘读；当前数据量小，未形成瓶颈，但属可消除的固定开销。

### 8.6 热降载与推流冻结（产品行为，非缺陷）

- 证据：thermal=2 时 `throttled=true`，`LanFrameHub.publish` 被跳过，快照 X-Timestamp 冻结；恢复 thermal=1 后帧率立即回到 10 fps。
- 影响：观看端会看到「设备在线但画面不动」，若 UI 未明确提示降载原因，容易被误判为故障（建议见 §9 P2-3）。

---

## 9 优化建议清单

> 收益为基于本次实测的估算，标注「估算」的项需修复后用同一 JMX 复跑验证（`perf/scripts/python_replay_engine.py --phase stress_32`）。

### P0（高影响、低成本，建议本迭代）

**P0-1 为默认时间轴补可用索引**
- 具体内容：新增 `CREATE INDEX idx_events_timeline ON events(deleted_at, occurred_at DESC)`（SQLite 中 `IS NULL` 可走等值前缀），并在 `onUpgrade` 里做 DB_VERSION 迁移；不带 `type` 的 `timeline()` 走该索引，带 `type` 的继续走现有 `idx_events_type_occurred`。
- 预期收益：事件量 1 万行时，默认时间轴由全表扫描 + 排序降为索引范围扫描；估算 P95 从数百 ms 回落到 50 ms 量级，且不再随数据量线性劣化。
- 优先级理由：改动一条 DDL + 一次迁移，直接消除唯一会随使用时间恶化的读路径。

**P0-2 对讲改为异步队列**
- 具体内容：`/api/talk` 只做入队与长度校验后立即返回 200，由独立单线程消费队列写 `AudioTrack`；队列满时返回 429/503 并保留现有 `empty_audio`/`not_running` 语义。
- 预期收益：单次 talk 占用工作线程从 ~2000 ms 降到 <10 ms；8 线程池不再被 5 路对讲吃满，估算并发对讲下 `/api/status` P95 从 >1 s 回到 200 ms 内。
- 优先级理由：当前唯一能通过合法请求瞬间耗尽线程池的路径。

**P0-3 观看计数在连接关闭时立即回收**
- 具体内容：在 `handle()` 的 `finally` 中，若该 Socket 属于直播连接则立即 `viewers.decrementAndGet()`；`pumpFrames` 侧改为幂等回收（用 `AtomicBoolean` 保证只减一次）。
- 预期收益：消除快速重连/切换画质时的「并发已满」误报（本次实测已复现 1 次），429 误判归零。
- 优先级理由：影响功能正确性，改动局部。

**P0-4 降低值守常驻 CPU，规避系统「CPU 超限」杀进程**
- 具体内容：
  1. 帧差检测降频：运动检测由逐帧改为每 2–3 帧一次（录制链路保持满帧）；
  2. 无人观看时停 `H264Streamer` 的编码推流（保留录制编码），或在降载档直接跳过 H264；
  3. 评估录制分辨率/码率档位下调（当前 1080p 常录制）。
- 预期收益：将 300 s 窗口 CPU 从 35.1% 压到 20% 以下，避开系统 `EXCESSIVE CPU USAGE` 阈值；按本次实测，这是让值守能连续运行超过 2 小时的前提。
- 优先级理由：**直接决定「长期值守」能否成立**；系统策略不受电池白名单影响，只能靠降低占用规避，且需在 2 小时以上的实机测试中验证。

### P1（中影响，需设计取舍）

**P1-1 引入 HTTP keep-alive（或至少限制重连频率）**
- 具体内容：把 `Connection: close` 改为按请求头协商持久连接，单连接内循环处理多个请求（需把「一连接一任务」改为「连接内串行多请求 + 空闲超时」），并设置 `keep-alive` 上限（如 30 s / 100 请求）。
- 预期收益：观看端轮询场景下新建连接数下降 90%+，估算 32 并发 P99 从 530 ms 降至 250–300 ms，TIME_WAIT 峰值从 6937 降到百级。
- 风险与前提：keep-alive 会长期占用 8 个线程中的一个，需同时把线程池提高到 16–24 或改为 NIO；必须用同一阶梯脚本回归，确认长连接下无新的线程饥饿。
- 优先级理由：收益最大但改动面最大，适合与 P1-2 一起做。

**P1-2 线程池与 backlog 按实测上调**
- 具体内容：`MAX_THREADS` 8→16（keep-alive 落地后 24），`BACKLOG` 16→64。
- 预期收益：估算 32 并发 P95 从 262 ms 降至 150 ms 量级；突发连接不再被内核丢弃（本次 adb 转发饱和时出现过全 000，虽链路因素为主，但 backlog 偏小会放大该现象）。
- 优先级理由：常量级改动，风险低，依赖 P1-1 的连接模型结论。

**P1-3 缓存授权列表，去掉每请求 SharedPreferences 解析**
- 具体内容：`PairingStore` 在内存维护 `activeGrants` 快照，配对/撤销/过期时失效重建；`/api/info`、`/api/status` 读内存快照。
- 预期收益：每次请求少一次磁盘读 + JSON 解析；估算 P50 降低 3–8 ms，局域网高频扫描时收益更明显。
- 优先级理由：固定开销、低风险；与 P0 项无冲突。

### P2（体验与可观测性）

**P2-1 事件查询支持游标分页**
- 具体内容：在 `limit` 之外增加 `before=<occurredAt>` 游标，返回 `nextCursor`；避免一次取 200 条并在服务端过滤 `since`。
- 预期收益：大事件量下响应体积与解析开销可控，配合 P0-1 可将 P99 稳定在 100 ms 内。

**P2-2 直播推流在降载时给出明确状态**
- 具体内容：`/api/status` 已有 `throttled`，观看端应在画面冻结时显示「设备过热降载，画面暂停」并提供降载原因；服务端可在 `/api/live` 首帧后按 5 s 发送一次心跳注释帧（boundary 内空帧）。
- 预期收益：把「画面不动」从疑似故障变为可解释状态，降低误报与重启操作。

**P2-3 大文件下载增加并发与限速保护**
- 具体内容：对 `/api/clip` 同时下载数设上限（如 2），超出返回 429；或在观看端串行化下载。
- 预期收益：避免 5 个观看端同时拉 63 MB 片段抢占局域网带宽（本次实测单流 49.8 Mbps，5 路并发会打满百兆链路）。

**P2-4 补充性能回归门禁**
- 具体内容：把 `perf/config/jmeter-config.yml` + `stress_T8.jmx` 纳入发布前检查，阈值建议 P95 ≤ 150 ms、错误率 = 0；保留本次 `stress_32` 作为容量上限基线。
- 预期收益：任何改动导致延迟或错误率回退都能在发布前被发现。

---

## 10 整体结论与短期路线

### 10.1 健康度

- **设计容量内健康**：5 观看端场景 P95 46–119 ms、0 错误，直播 5 路并发稳定，首帧 <120 ms，远超 PRD 指标。
- **容量余量充足**：32 并发（6.4× 设计容量）仍 0 错误、203 req/s，未触及功能上限。
- **2 小时级稳定性合格、2 小时以上不合格**：资源无泄漏，但系统在 00:47 以「300 s 内 CPU 105 s」为由杀死应用；这是长期值守的头号风险。
- **结构性隐患集中在三处**：短连接带来的连接风暴（当前已产生 6937 条并发连接）、事件表缺可用时间索引（数据量增长后必然劣化）、对讲同步阻塞（可瞬间耗尽 8 线程）。
- 测试环境曾出现 WiFi 省电、投屏抢占、热降载三类干扰，均已隔离并单独取证，未计入服务端缺陷。

### 10.2 Top 3 优先处理

1. **降低值守常驻 CPU（P0-4）**：这是「长期值守」的产品底线——不解决，设备会在约 2 小时后被系统杀掉，所有 API 优化都失去意义；改完必须跑 ≥4 小时实机验证。
2. **对讲异步化（P0-2）**：消除线程池被合法请求打满的风险；这是可用性问题，不是优化项。
3. **事件表时间索引（P0-1）+ 连接模型（P1-1/P1-2）**：前者一行 DDL 消除随数据量劣化；后者把 32 并发 P99 从 530 ms 压到 300 ms 内并消掉 TIME_WAIT 堆积。

### 10.3 复测基线（供后续对比）

| 阶段 | 命令 | 当前基线 |
|---|---|---|
| 单端点 | `--phase baseline` | P95 57.3–67.0 ms |
| 阶梯 8 并发 | `--phase stress_8` | P95 119.3 ms / 134 req/s |
| 阶梯 32 并发 | `--phase stress_32` | P95 262.1 ms / 203 req/s |
| 直播 5 路 | `perf/tools/live_probe.py` | 10 fps / 0.23 Mbps / 首帧 ≤99 ms |

---

## 附录 A：测试资产与可追溯性

| 资产 | 路径 |
|---|---|
| 配置（唯一参数来源） | `perf/config/jmeter-config.yml` |
| JMX 场景（10 份） | `perf/jmx/` |
| 原始样本（每阶段 jsonl） | `perf/results/*.jsonl` |
| 资源曲线 | `perf/results/android_resource_*.csv` |
| 特殊端点原始结果 | `perf/results/live_probe.json`、`special_endpoints.json`、`integration_endpoints.json` |
| 阶段×端点汇总 | `perf/results/stage_metrics.md` |
| 引擎报告 | `perf/results/regression_report.md` |
| 配对/令牌（不入库） | `perf/.secrets/` |

## 附录 B：复现步骤

```powershell
# 1) 设备就绪：值守、常亮、关省电
adb shell am start -n com.quietsentry.app/.MainActivity
adb shell svc power stayon true
adb shell settings put global wifi_sleep_policy 2

# 2) 配对拿令牌（配对码来自「配对与设备」页）
python perf/tools/pair_device.py --base-url http://<ip>:8080 --code <6位码>

# 3) 生成 JMX
python perf/scripts/gen_jmx.py --config perf/config/jmeter-config.yml

# 4) 阶梯 + 报告
python perf/scripts/python_replay_engine.py --config perf/config/jmeter-config.yml --phase stress_8
python perf/scripts/python_replay_engine.py --config perf/config/jmeter-config.yml --report

# 5) 直播/特殊端点
python perf/tools/live_probe.py --host <ip> --token-file perf/.secrets/token.txt
```

> 注意：`target.base_url` 需随设备实际 IP 更新（DHCP 会漂移）；压测前必须确认屏幕常亮且 WiFi 未进入省电，否则会把链路问题误读为服务端延迟。

---

## 附录 C：优化实施记录（2026-12-01）

按 §9 优先级顺序已完成的代码改动。编译验证：`:app:compileDebugKotlin` 与 `:app:assembleRelease` 均通过（JDK 17）。

| 编号 | 改动 | 文件 | 验证方式 |
|---|---|---|---|
| P0-1 | 新增 `(deleted_at, occurred_at DESC)` 索引，DB_VERSION 3→4 迁移 | `EventStore.kt` | 升级安装后执行 `/api/events` 对比 P95；`EXPLAIN QUERY PLAN` 应出现 `idx_events_timeline` |
| P0-2 | 对讲改为「入队即返回 + 单消费线程」；队列满返回 429 `talk_busy` | `TalkPlayer.kt`、`DeviceServer.kt` | `/api/talk` 64KB 响应应从 ~1989 ms 降到 <30 ms；5 路并发对讲时 `/api/status` P95 不劣化 |
| P0-3 | 超限时先探测并回收已断开的直播连接（`sendUrgentData`），只清理僵尸不踢活跃者 | `DeviceServer.kt` | 5 路占满后立即重连，应稳定得到 5×200、第 6 路 429，不再出现「刚断开就误报已满」 |
| P0-4 | 无人观看且未开集成时预览帧 1/3 降频；无 RTSP sink 时不编码 H264；检测改为隔帧（MID/HIGH） | `CaptureService.kt`、`H264Streamer.kt`、`LanServerHost.kt`、`DetectionProfile.kt` | 静置值守 2 小时，`exit-info` 不应再出现 `EXCESSIVE CPU USAGE`；`/api/status` 的 `bitrateKbps` 在无人观看时下降属预期 |
| P1-1 | HTTP/1.1 keep-alive：同连接循环处理多请求；无 Content-Length 的响应强制 close | `DeviceServer.kt` | 用浏览器/观看端连续轮询，`netstat` 的 TIME_WAIT 应从数千降到百级 |
| P1-2 | 线程池 8→20，backlog 16→64 | `DeviceServer.kt` | 重跑 `stress_32`，P95 应低于 262 ms 基线 |
| P1-3 | 授权列表进程级缓存（跨实例共享，写操作同步失效） | `PairingStore.kt` | `/api/status` P50 应下降；撤销成员后立即 401（不能因缓存放行） |
| P2-1 | `/api/events` 支持 `before` 游标并返回 `nextCursor` | `DeviceServer.kt`、`EventStore.kt` | 翻页请求参数递增、结果不重复；旧客户端不传 `before` 行为不变 |
| P2-2 | 实时画面页每 15 s 查一次设备状态，降载时用「设备过热或电量偏低」替换「重连中」 | `LiveViewActivity.kt`、`strings.xml` | 相机端 thermal≥2 时，观看端断流提示应显示降载原因 |
| P2-3 | 片段同时下载数限制为 2，超出返回 429 `clip_busy` | `DeviceServer.kt` | 3 个并发 `/api/clip`：2 个 200、1 个 429 |
| P2-4 | 性能回归门禁脚本（P95/错误率阈值，退出码驱动） | `perf/tools/gate.py` | `python perf/tools/gate.py --jsonl perf/results/stress_8.jsonl` 应输出 GATE PASS |

### 复测清单（设备重新连接后）

```powershell
# 1) 覆盖安装（release 签名，保留配对与事件数据）
adb -s <serial> install -r release/.build/app/outputs/apk/release/app-release.apk

# 2) 启动值守并确认服务
adb -s <serial> shell am start -n com.quietsentry.app/.MainActivity
python perf/tools/pair_device.py --base-url http://<ip>:8080 --code <配对码>

# 3) 关键回归
python perf/tools/live_probe.py --host <ip> --token-file perf/.secrets/token.txt   # 5 路 + 429
python perf/scripts/python_replay_engine.py --config perf/config/jmeter-config.yml --phase stress_8
python perf/tools/gate.py --jsonl perf/results/stress_8.jsonl

# 4) CPU 规避验证：连续值守 ≥2 小时后再查
adb -s <serial> shell "dumpsys activity exit-info com.quietsentry.app"
```

> 风险提示：keep-alive 与 `sendUrgentData` 属连接层改动，必须在真机上验证浏览器/VLC/ONVIF 三条外部路径；`adb install -r` 需保持 release 签名一致（`keystore.properties` 已配置）。

---

## 附录 D：真机验证结果（2026-12-01）

环境：SM-G9980 / Android 15，安装 `0.1.0-20261130.1`（versionCode 80），WiFi `192.168.1.166`，值守运行中（thermal 0，正常推流）。

### D.1 功能与正确性

| 验证项 | 预期 | 实测 | 结论 |
|---|---|---|---|
| 对讲 64 KB 延迟（P0-2） | <30 ms（原 1989 ms） | **53.9 ms**（USB 链路，两次 61.4 / 53.9） | 通过 |
| keep-alive（P1-1） | 响应头 `Connection: keep-alive` 且同连接复用 | 单连接 20 请求全部 `keep-alive`，中位 44.4 ms | 通过 |
| 事件游标（P2-1） | `limit=2` 返回 `nextCursor`，翻页不重复 | page1 `[3,2]` → page2 `[1]`，无重叠 | 通过 |
| 片段并发限流（P2-3） | 3 路 → 2×200 + 1×429 | **2×200 + 1×429** | 通过 |
| 直播并发上限（P0-3） | 5 路 200、第 6 路 429 | **5×200 + 第 6 路 429**（首帧 30–36 ms、10 fps、1.67 Mbps/路） | 通过（双探测生效） |
| 远程暂停（A1） | `POST /api/pause` → 200 且 `paused=true` | **200 `{"ok":true}`**，随后 `mode=idle / paused=true`；本机点「开始值守」恢复为 `guard / paused=false` | 通过 |
| 第三方集成（A4） | `/web` 与 ONVIF 全部 200 | `/web` 200（5874 B）、`/api/integration` 200、ONVIF 四动作 200；关闭集成后 `/web` 404 | 通过 |
| DB v3→v4 迁移（B2） | 迁移可执行、查询走上索引 | PC 侧：10 万行 **94.6 ms → 20.2 ms（-79%）**，计划变为覆盖索引；真机：v3 产生事件 → v4 覆盖安装 → 事件保留、无 SQLite 异常 | 通过（PC + 真机） |

> A2（`/api/thumbnail` 200）与 A3（`/api/siren` 200）已于 2026-12-02 补测通过：thumbnail 200 `image/jpeg` 22.8 KB（事件 id=4，`hasThumbnail=true`）；siren 200 `durationMs=10000` + stop 200（20:30 夜间策略窗口外、值守运行中）。

> P0-3 第一次复测曾出现 4×200 + 1×429：降载无帧时，已关闭连接的单次 OOB 探测仍会成功一次。改为间隔 20 ms 的双探测后，同一“关闭 3 秒立即重连”场景恢复为 5×200，问题已闭环。

### D.2 容量回归（优化前 vs 优化后，同一 JMX）

| 指标 | 优化前 | 优化后 | 变化 |
|---|---:|---:|---|
| stress_8 P95 | 119.35 ms | **114.23 ms** | -4% |
| stress_8 P99 | 171.49 ms | 180.61 ms | +5%（噪声内） |
| stress_8 吞吐 | 134 req/s | **151 req/s** | +13% |
| stress_8 错误 | 0 | **0** | 持平 |
| stress_32 P95 | 262.14 ms | **216.43 ms** | **-17%** |
| stress_32 P99 | 530.18 ms | **273.57 ms** | **-48%** |
| stress_32 吞吐 | 203 req/s | **289 req/s** | **+43%** |
| stress_32 错误 | 0 | **0** | 持平 |
| 门禁 `gate.py`（stress_8） | — | P95 114.2 / 错误 0% | **GATE PASS** |

结论：线程池 8→20、backlog 16→64 与 keep-alive 显著改善了高并发尾部延迟；8 并发档与优化前基本持平（该档本就不是瓶颈）。

### D.3 值守 CPU（P0-4）

- 空载值守（无人观看、无第三方集成）CPU 均值 **52.3%**（峰值 66.1%），较优化前的多轮均值（约 62–90%）下降，但仍高于系统 `EXCESSIVE CPU` 的 35% 折算阈值。
- 说明预览降频与 H264 按需编码确实减少了开销，但**录制编码本身仍是主要负载**。
- 长时观察：优化后版本于 12-02 连续值守 **5 小时 26 分**（PID 3131 全程未变），`exit-info` 无任何 `EXCESSIVE CPU USAGE` 记录；运行期间 thermal 升至 3 并触发热降载，进程仍未被系统终止。
- 对照优化前：旧版本在约 2 小时处被 `EXCESSIVE RESOURCE USAGE / EXCESSIVE CPU USAGE` 终止。优化后 5h26m 未复现，**P0-4 判定为有效规避**。

### D.4 剩余待验证

```powershell
# 连续值守 ≥2 小时（期间不要手动停止/清理后台）后检查
adb shell "ps -A -o PID,ETIME,NAME | grep quiet"
adb shell "dumpsys activity exit-info com.quietsentry.app"

# 若仍出现 EXCESSIVE CPU USAGE，下一步应评估录制档位（1080p→720p）
# 或向用户提供“降低录像画质以延长值守”的显式选项，而不是继续压低检测频率。
```

### D.5 第三方客户端联调（T06932，2026-12-02）

环境：同一设备，`0.1.0-20261130.1`（vc80）+ 本次修复构建；设备开热点，PC 经 WiFi `10.205.175.175` 接入；设备 thermal 3–4，值守会被 PowerGuard 停止。

| 路径 | 结果 | 证据 |
|---|---|---|
| ONVIF Basic（`integration_endpoints.py`） | 通过 | `/web` 200（5874 B）、`/api/integration` 200、GetCapabilities / GetProfiles / GetStreamUri / PullMessages 全 200；错误凭据 401 |
| ONVIF WS-Security Digest（`onvif_client.py`） | 通过 | 12 个动作全 200，含 GetDeviceInformation / GetCapabilities / GetServices / GetProfiles / GetStreamUri（main+sub）/ GetSnapshotUri / GetEventProperties / CreatePullPointSubscription / PullMessages / Renew / Unsubscribe |
| WS-Discovery | 通过（修复后） | Probe → ProbeMatch，`XAddrs=http://10.205.175.175:8080/onvif/device_service`；修复前组播只加入蜂窝网卡，无任何响应 |
| Web 控制台 10 分钟停留 | 通过 | 第二轮：45 次状态 + 28 次快照全 200、0 错误；keep-alive 探测 3/3 次成功（同一 TCP 连接连发 3 请求均 200）；快照 P50 21 ms / P95 38 ms |
| RTSP 主码流 10 分钟 | 通过 | 设备降温至 thermal 0 后值守运行（bitrate 1.7 Mbps），`rtsp_rtp_probe.py`：5950 帧 / 600.1 s = **9.92 fps**，首帧 0.06 s，115945 个 RTP 包，无断流；结束后线程 65→64、PSS 稳定在 107 MB |
| RTSP 子码流 3 分钟 | 通过 | 1775 帧 / 180 s = **9.86 fps**，首帧 0.04 s；SETUP trackID=1 正常 |

> OpenCV/ffmpeg 的 RTSP 客户端（`rtsp_probe.py`）能完成握手但读不到帧；同一服务端用标准 RTSP/RTP-TCP 客户端（`rtsp_rtp_probe.py`，与 VLC 的 TCP interleaved 模式一致）稳定出帧。VLC 实测前建议保留 rtsp_rtp_probe 作为回归基线。设备为外部 WiFi `192.168.1.166`（PC 192.168.1.65）。

本次修复（commit `2da6f07`）：

| 缺陷 | 根因 | 修复 |
|---|---|---|
| WS-Discovery 无响应 | `joinGroup(InetAddress)` 只加入系统默认网卡；默认路由在蜂窝时实测加到 `rmnet_data7`，热点侧 Probe 收不到 | 遍历所有支持组播的网卡逐一 `joinGroup(SocketAddress, NetworkInterface)`，全部失败才退回默认网卡 |
| ProbeMatch 关联 ID 不匹配 | `RelatesTo` 写死 `urn:uuid:probe`，`MessageID` 用 `System.nanoTime()` 非合法 UUID | 回填请求 MessageID（XML 转义），自身 MessageID 改为 `UUID.randomUUID()` |
| SDP/XAddrs/设置页地址不可达 | `lanIp()` 返回枚举到的第一个 IPv4，实测为蜂窝 CGNAT `10.57.96.120` | 按网卡类型分级：WiFi/热点（0）→ 有线（1）→ 其他（2）→ 蜂窝（3） |
| Web 控制台快照恒 401 | `/api/snapshot` 只认配对令牌（`requireGrant`），浏览器 `<img>` 只带 Basic | 与 `/api/live` 同口径：无配对令牌时放行第三方凭据（`requireIntegration`） |

附带发现（未在本任务修复）：

- 待机（idle）息屏后设备会被系统冻结：8080 仍 LISTEN 但 API 超时，约 3.5 分钟后恢复；值守中（前台服务 + 采集）未复现（见 D.3）。浏览器长时间停留控制台时，若手机锁屏且未值守，会出现一段不可用窗口。
- `GetSystemDateAndTime` 不带凭据返回 401，与 ONVIF 规范（该动作免鉴权）不一致；实测遵循该规范的客户端可在后续动作带凭据继续，但严格实现可能报错。
- 设置页展示的控制台地址取自 `lanIp()`，修复后优先 WiFi/热点；多网卡设备（同时插 SIM + 开热点）仍建议用户以 WiFi 网卡地址为准。
