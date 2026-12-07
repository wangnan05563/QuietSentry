# T08570 发布检查与安装包冒烟（2026-12-07）

## 结论

本机 Tauri/Rust/MSVC 打包链已就绪，`scripts/build-pc.ps1 -SkipPortable` 成功产出并签名 NSIS 安装包；静默安装、启动、窗口响应、静默卸载全部通过，T08570 的安装包级冒烟缺口已闭环。

## 构建

```text
命令：scripts\build-pc.ps1 -SkipPortable
结果：exit 0
产物：release\QuietSentry-Console-0.1.0-20261203.2-x64-setup.exe
大小：3,486,768 bytes（3.32 MiB）
SHA256：C0028480DB2CB53CD35AA078502EA09A8997B0377F18F93AE501E944BD17AD6A
版本：0.1.0-20261203.2
提交：0f3d817（dirty=false，见 release/pc-build-info.json）
签名：Authenticode Status=Valid（证书指纹 4E64C6C1921DA48082192AA306030BA119C51D82）
```

构建过程完成 `tsc -b && vite build`、Rust release 编译、NSIS 打包与签名；前端 89 modules，安装包 3.32 MiB。

## 最终产物（2026-12-07 21:26 追加构建）

T08569 真机验收发现并修复了 Console 片段状态刷新问题，`release` 目录随后从干净提交重新构建，首轮 `0f3d817` 产物已被覆盖。最终交付以本节为准：

```text
提交：94d5a14（dirty=false，见 release/pc-build-info.json）
大小：3,485,096 bytes
SHA256：3A5097DDB681059BDF3EC74315B84BF68FF4800B14AEFE77B67989D30D84AAF3
签名：Authenticode Status=Valid（证书指纹 4E64C6C1921DA48082192AA306030BA119C51D82）
安装：/S /D=C:\PYFIX_~4\qs-final，exit 0
启动：PID 49548，MainWindowTitle=QuietSentry Console，exe 13,981,696 bytes
卸载：uninstall.exe /S，exit 0，安装目录已删除
```

首轮 `0f3d817` 的安装/截图记录保留用于追溯，不删改；最终发布请使用上述 SHA256 对应的产物。

## 安装包冒烟


1. 静默安装到隔离目录 `C:\PYFIX_~4\qs-install`：`setup.exe /S /D=C:\PYFIX_~4\qs-install`，exit 0。
2. 安装目录产出 `quietsentry-console.exe`（13,981,696 bytes）与 `uninstall.exe`。
3. 启动应用：PID 33768，`Responding=True`，`MainWindowTitle=QuietSentry Console`，FileVersion `0.1.0-20261203.2`。
4. 窗口截图：`docs/evidence/t08570/installed-app-2026-12-07.png`，可见监控工作台、在线设备 2/5、今日事件 3 条、AI 值守已关闭。
5. 静默卸载：`uninstall.exe /S`，exit 0；安装目录已删除，进程退出。

## 验证

- `tsc -b`：0 错误（构建前自动执行）。
- `vitest run`：45 个测试文件、258 项全部通过。
- 安装包签名、安装、启动、卸载均为本机实测，不是静态推断。

## 边界

- 本轮只做 PC 安装包级冒烟，未连接真实 Android 摄像头，也未执行 8 品牌真机矩阵与 7 天稳定性；该发布门禁仍由 `docs/06-发布与商店提交清单.md` §7 跟踪（仅观察不建单）。
- 安装目录使用临时路径并在验收后卸载，未改动用户现有安装与生产配置。
