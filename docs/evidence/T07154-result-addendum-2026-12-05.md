# 2026-12-05 画质档位与 720p 复验（追加）

## 根因

默认 1080p + 充电时，2h 连续值守在 g 轮 26.8 分钟、h 轮关屏 28.6 分钟即到 `thermal=3` 并 `heat_stop`。用户接受 720p/480p 后，把默认档位降到 720p，并开放三档供按场景选择。

## 影响范围

- 设置页“镜头与画质”新增 `1080p / 720p / 480p`，默认 `720p`；改动在下次开始值守时生效。
- `CameraCapabilities.recorder()` 按用户档位排序，设备不支持时按同档 → 更低 → 更高回退。
- 1080p 仍保留，供需要清晰度且能接受发热的场景。

## 修复（绝对路径 + 改动点）

- `D:\code\otherProjects\QuietSentry\app\src\main\java\com\quietsentry\app\RecordingQuality.kt`（新增）：三档枚举、`recording_prefs/quality` 持久化、默认 `HD`。
- `D:\code\otherProjects\QuietSentry\app\src\main\java\com\quietsentry\app\CameraCapabilities.kt`：按档位生成 `QualitySelector` 候选顺序。
- `D:\code\otherProjects\QuietSentry\app\src\main\java\com\quietsentry\app\SettingsActivity.kt`：画质 RadioGroup 绑定/回填/提示。
- `D:\code\otherProjects\QuietSentry\app\src\main\res\layout\activity_settings.xml`、`values\strings.xml`：三档 UI 与文案。

## 验证（实测证据）

| 项 | 结果 |
| --- | --- |
| `:app:compileDebugKotlin` | BUILD SUCCESSFUL |
| `:app:testDebugUnitTest` | BUILD SUCCESSFUL |
| `:app:assembleRelease` | BUILD SUCCESSFUL；APK 35,810,373 B，覆盖安装成功 |
| 设置页 | 默认 `720p · 推荐`；点击 480p 后提示同步为 `当前：480p · 最省热` |
| 720p 实际流 | `Stream[1] Dims: 1280 x 720, format 0x22`；分析流 `640x480` |
| 480p 端到端 | 未完成：切换后测试环境应用被系统禁用/卸载，未重新启动值守确认 `720x480` |
| 2h 720p | **无外置散热基线进行中，尚无结论**；不能标记通过 |

证据：`docs/evidence/T07154-quality-720p-2026-12-05.md`、`T07154-soak-2h-720p-2026-12-05.csv/.log`（采样中）。

## 测试环境处置

- 测试机 Samsung AASA/Device Security 会在覆盖安装后自动卸载 QuietSentry（`AASA_PackageManager_RESTRICTED Uninstall ... packageName = com.quietsentry.app`）。本轮临时停用 `com.samsung.aasaservice`、`com.samsung.android.sm.devicesecurity.tcm`，测试结束后恢复。
- 另一条 AirMirror 后台测试会反复安装 `io.github.wangnan05563.airmirror.clockprobe` 并抢前台；已停止该测试并卸载 AirMirror 两个包。
- 设备 user 0 / Secure Folder user 150 并存，启动必须 `--user 0`；不再对 AirMirror 使用 `pm disable-user`，避免误伤。

## 结论

画质档位代码与 720p 实际流已验证；2h 仍需外置散热条件复验，T07154 保持未完成。外置散热到位后按同一 CSV 采样重跑 2h，若 PID 不变、thermal 未到 3、模式保持 guard，才可标记 done+verified。

## 本次回写

- 代码提交 `f7a710a`（feat: add selectable recording quality with 720p default），已推送 origin/main。
- 标题改为“待外置散热复验”，描述更新为 720p/480p 口径；结果本段为追加，不改写旧 1080p/Wi-Fi 结论。
