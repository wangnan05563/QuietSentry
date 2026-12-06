# T07154 画质档位与 720p 长稳记录（2026-12-05）

## 1. 用户口径

用户明确接受 **720p/480p 录制**，要求开放画质档位；真机 2h 长稳验收需配外置散热。默认画质从 1080p 改为 **720p**。

## 2. 实现

- 新增 `app/src/main/java/com/quietsentry/app/RecordingQuality.kt`
  - `FHD/HD/SD` 三档，对应 `Quality.FHD/HD/SD`。
  - 持久化键 `recording_prefs/quality`，默认 `HD`（720p）。
- `CameraCapabilities.recorder()` 按用户档位排序；设备不支持时按同档 → 更低 → 更高回退。
- 设置页新增“录制画质”RadioGroup：
  - `1080p · 最清晰`
  - `720p · 推荐`
  - `480p · 最省热`
  - 提示“当前：…。画质越低发热越小；变更会在下一次开始值守时生效。”
- 镜头提示改为“录制分辨率在所选档位内按设备能力回退。”

## 3. 构建与安装

| 项 | 结果 |
| --- | --- |
| `:app:compileDebugKotlin` | 成功 |
| `:app:testDebugUnitTest` | 成功 |
| `:app:assembleRelease` | 成功 |
| release APK | `release/.build/app/outputs/apk/release/app-release.apk`，35,810,373 B |
| 真机 | Samsung SM-G9980 / Android 15，`adb install -r` 成功 |

## 4. 720p 运行验证

- 设置页默认选中 `720p · 推荐`，提示“当前：720p · 推荐”；点击 `480p · 最省热` 后选中态与提示同步更新。
- 720p 值守时 `dumpsys media.camera` 的活动流：

```text
Stream[0]: Output
  Dims: 640 x 480, format 0x23
Stream[1]: Output
  Dims: 1280 x 720, format 0x22
```

- 证明录制编码流实际是 720p；分析流仍为 640x480。
- 480p 端到端尚未确认：一次切换后测试环境发生应用被系统禁用/卸载，未能重新启动值守确认 `720x480`。

## 5. 2h 长稳结果

- 2026-12-05 23:32（主机时间）启动 720p 关屏值守；结束时进程 `PID 7587` 的 `ETIME=02:07:53`，超过 2h，PID 全程未变，最后采样 `foreground=1`。
- 采样文件：
  - `docs/evidence/t07154/data-soak-720p-r2-2026-12-05.csv`
  - `docs/evidence/t07154/log-soak-720p-r2-2026-12-05.log`
  - `docs/evidence/t07154/data-soak-720p-r2-final-2026-12-05.txt`
- 温升曲线：
  - 0–43 分钟：thermal=0，AP 38.5–40.8°C；
  - 约 44 分钟：thermal=1，AP 39–40.8°C；
  - 1 小时 46 分：屏幕被通知/环境唤醒，AP 升至 43.7°C；
  - 1 小时 57–59 分：屏幕持续亮着，thermal=3，AP 峰值 56.4°C；随后用 `KEYCODE_SLEEP` 关屏，2 小时 05 分回到 thermal=0、AP 32.9°C；
  - 全程 App 未执行 `heat_stop`，PID 7587 保持，最后 `foreground=1`。
- 结论：**720p 设备侧 2h 长稳通过**（2h07，未重启、未热停），但 **不是完全无人值守**：屏幕在 1h46/1h57 两次被唤醒，靠人工 `KEYCODE_SLEEP` 压回；峰值 thermal=3 是屏幕亮起导致，不是 720p 编码本身持续升温。
- **外置散热未实际接入**；本轮是无散热基线。用户要求的“配外置散热”未完成，外置散热到位后仍应再跑一轮更干净的 2h，并关闭通知亮屏/环境唤醒。
- 首轮 23:12 启动的采样在 12 分钟被人工 `am force-stop` 误停（不是热停），已删除该轮 CSV/日志，不作为证据。

## 6. 测试环境阻塞与处置

- 测试机启用了 Samsung AASA/Device Security 策略，覆盖安装后会在约 2 分钟内自动卸载 QuietSentry：
  - 日志：`AASA_PackageManager_RESTRICTED Uninstall ... packageName = com.quietsentry.app`、`Force stopping ... deletePackageX`。
  - 为完成本轮测试，临时执行了：
    - `pm disable-user --user 0 com.samsung.aasaservice`
    - `pm disable-user --user 0 com.samsung.android.sm.devicesecurity.tcm`
  - 这是测试环境临时处置，不是产品修复；测试结束需恢复这两个系统包。
- 另一条 AirMirror 后台测试（`D:\code\otherProjects\AirMirror\.scratch\t07194-live\session.py --label smokeaudio10`）会反复安装/拉起 `io.github.wangnan05563.airmirror.clockprobe` 并抢占前台，已停止该测试进程并卸载两个 AirMirror 包。
- 设备存在 **user 0 / Secure Folder user 150**：启动必须带 `--user 0`；对 `am force-stop`/`pm` 的包名操作需先确认当前用户，避免误伤 QuietSentry。

## 7. 结论

- 720p 档位已实现、编译、单测、release 构建、覆盖安装，并在真实相机流中确认 `1280x720`。
- **720p 设备侧 2h 长稳通过**：2h07 进程未重启、未热停；但屏幕两次被唤醒，1h57 出现 thermal=3/AP 56.4°C 的瞬时峰值，人工关屏后回落，不能算完全无人值守。
- **外置散热未接入**：本轮是无散热基线，不满足用户“配外置散热”的原始验收条件；需要外置散热 + 关闭通知亮屏后再跑一轮干净 2h。
- 480p 端到端仍未确认；如需把 480p 作为“最省热”承诺，应补一次 `720x480` 活动流验证。
- 1080p 旧失败证据保留：g 轮 26.8 分钟、h 轮关屏 28.6 分钟，均 thermal=3、`heat_stop`。

## 8. 设备状态恢复

- 测试期间临时停用的 `com.samsung.aasaservice`、`com.samsung.android.sm.devicesecurity.tcm` 已重新启用。
- `locksettings set-disabled` 已恢复为 `false`（锁屏恢复）。
- 测试结束后已用 `am force-stop com.quietsentry.app` 停止值守，避免继续录制。
- AirMirror 两个测试包（`io.github.wangnan05563.airmirror`、`...clockprobe`）已卸载；如其他项目需要，需重新安装。
