# T08606 设备端「仅 Owner 可暂停」服务端校验复核

日期：2026-12-08 · 真机：SM-G9980 / Android 15 (API 35) / App 0.1.0-20261203.2

## 结论

设备端 `/api/pause` 的服务端角色校验已经在 `27068a8` 实现，本轮没有改 Android 鉴权逻辑；本次用真机重新完成 Member 越权回归，确认 Member 请求返回 `403 owner_required` 且设备状态不变。T08606 的来源描述「Android 端鉴权不在本仓库」已过时，实际代码就在本仓库 `app/src/main/java/com/quietsentry/app/DeviceServer.kt`。

Console 设置页原有一条过时提示「设备端仍需补齐『仅 Owner 可暂停』的服务端校验；未完成前 P0 不可验收」，会让人误以为缺口仍在；本轮已改成实际口径。

## 代码路径

- `D:\code\otherProjects\QuietSentry\app\src\main\java\com\quietsentry\app\DeviceServer.kt:751-758`
  - `handlePause` 先 `requireGrant(req, out)` 鉴权；
  - `grant.role != PairingStore.Role.OWNER` 时返回 `403 {"error":"owner_required"}`；
  - 只有 Owner 才继续检查 `CaptureService.isRunning` 并下发 `ACTION_PAUSE`。
- `D:\code\otherProjects\QuietSentry\app\src\main\java\com\quietsentry\app\PairingStore.kt:186-198`
  - `authenticate(token)` 返回带 `role` 的 Grant；过期令牌先清理再返回 null。
- `D:\code\otherProjects\QuietSentry\console\src\App.tsx:2083`
  - 过时提示改为「设备端已校验：远程暂停仅 Owner 可发起，Member/Guest 返回 403 owner_required；恢复仍需在 Android 本机确认。」

## 真机越权复核

测试方式：在真机「配对与设备」生成一次性 6 位码，用独立 P-256 公钥走 `POST /api/pair` 换取 Member 令牌；全程不读取、不输出 Owner 令牌。

```text
pair role=member hasToken=True fingerprint=48:E3:BC:51:72:97:15:23
before mode=idle paused=False
pause status=403 body={
  "error": "owner_required"
} elapsed=418ms
after mode=idle paused=False
leave=ok
member_check=True
```

- Member 的 `POST /api/pause` 被服务端拒绝，不是前端隐藏；
- 拒绝后 `paused=false`，设备没有被暂停；
- 测试结束用 Member 自己的 `/api/leave` 撤销临时授权，未占用 5 人名额。

历史交叉证据：`tools/verify/T06957-PC-UI测试与联调报告.md` 记录同一校验的 Owner/Member 双路径实测——Owner 200 `{"ok":true}` 且 `paused=true`（192ms），Member 403 `owner_required`（51ms），commit `27068a8`。

## 回归

- `cd console && npx tsc -b`：0 错误。
- `cd console && npx vitest run`：46 个文件 / 272 项全通过（含新增跨天演示事件用例）。
- 设备端真机复核见上；未修改 Android 鉴权代码，无需重新构建 APK。
- Console 从 `32838ba` 干净构建：`dirty=false`、`commit=32838ba`，setup SHA256 `7DC9B92DBDD821474DCAE2217DEC08E2A7F967F8EBFC5B9EADA7853725A513D7`；静默安装退出码 0，启动窗口 `QuietSentry Console`；打包后的 `dist/assets/index-*.js` 已确认包含新提示、不再包含旧提示。

## 产物

- `D:\code\otherProjects\QuietSentry\docs\evidence\t08606\pause-role-2026-12-08.md`（本文件）
- Console 设置页文案修正：`console\src\App.tsx`
