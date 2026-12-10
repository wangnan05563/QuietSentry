# QuietSentry Console

Windows 监控工作台，采用 Tauri 2 + React + TypeScript + Rust core + WebView2。

## 构建前置条件（Windows）

Rust 侧要真正链接出 exe，机器上必须具备这两样：

| 组件 | 判断依据 | 本机现状 |
| --- | --- | --- |
| MSVC 链接器 | `link.exe` 可执行 | 有，VS 2017 BuildTools `VC\Tools\MSVC\14.16.27023\bin\Hostx64\x64` |
| Windows SDK 导入库 | 链接时能找到 `kernel32.lib` 等 | **缺失**，报 `LNK1181: 无法打开输入文件 kernel32.lib` |

补齐方式：Visual Studio Installer → 给 BuildTools 勾上「使用 C++ 的桌面开发」，它会一并装 Windows 10/11 SDK。
不要把 SDK 的 lib 解压到仓库里当替代方案——这类目录体积在 1 GB 以上，且没有版本记录，
清理时会被当成缓存删掉（历史上 `console/.winsdk`、`console/.toolchain/msvc-lib` 就是这么来的）。

装完先跑一次自检，它会分别定位链接器与 SDK 库，缺哪个直接说哪个：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-build-env.ps1
```

> Git Bash 下不要直接跑 `cargo build`：`C:\Program Files\Git\usr\bin\link.exe` 是 coreutils 的
> `link`，会顶掉 MSVC 的 `link.exe`，报 `link: extra operand ...`。请在 PowerShell / cmd 里构建，
> 或临时把 MSVC 的 `bin\Hostx64\x64` 放到 PATH 最前面。

## 本地开发

```powershell
cd D:\code\otherProjects\QuietSentry\console
npm install
npm run dev
```

仅调试前端时可访问 `http://localhost:1420`。Tauri 桌面窗口使用：

```powershell
npm run tauri dev
```

## 验证

```powershell
npm run build
npm test
cargo check --manifest-path src-tauri/Cargo.toml
```

## 图标

操作按钮统一使用 [lucide](https://lucide.dev/)（`lucide-react`，ISC License）开源图标；按钮只显示图标，名称与功能通过悬浮提示呈现。

## 边界

- 不替代现有 Android 摄像头端。
- 无产品账号、无云中继、无订阅。
- P0 实时观看使用现有 Android HTTPS + MJPEG。
- 设备令牌只允许由 Rust core 写入 Windows Credential Manager/DPAPI。
