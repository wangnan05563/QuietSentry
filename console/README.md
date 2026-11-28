# QuietSentry Console

Windows 监控工作台，采用 Tauri 2 + React + TypeScript + Rust core + WebView2。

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

## 边界

- 不替代现有 Android 摄像头端。
- 无产品账号、无云中继、无订阅。
- P0 实时观看使用现有 Android HTTPS + MJPEG。
- 设备令牌只允许由 Rust core 写入 Windows Credential Manager/DPAPI。
