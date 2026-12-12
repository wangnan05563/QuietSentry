# T08753 全端 Logo 替换复核（2026-12-13）

## 范围

复核 `release/` 下的 Android APK 与 PC 安装包/便携版，以及 App 内部品牌资源，确认均已切换为毛发 3D Logo，而不是只验证渲染图。

## 结果

### Android APK

- 产物：`release/QuietSentry-0.1.0-20261211.2-release.apk`，versionCode 86，versionName `0.1.0-20261211.2`。
- `aapt2 dump badging`：`application-icon` 指向 `res/mipmap-anydpi-v26/ic_launcher.xml`。
- 解包 15 个 `res/mipmap-*-v4/ic_launcher*.png`，与仓库 `app/src/main/res/mipmap-*` 逐像素比对：MAE 0–0.001（0–255），全部一致；包含 xxxhdpi 192×192 legacy 图标与 432×432 foreground。

### PC 安装包与便携版

- 产物：`QuietSentry-Console-0.1.0-20261211.2-portable.exe`、`QuietSentry-Console-0.1.0-20261211.2-x64-setup.exe`。
- 用 `System.Drawing.Icon.ExtractAssociatedIcon` 提取 32×32 关联图标，目检为深绿底 + 青色毛绒盾 + 白环白点。
- `release/pc-build-info.json`：`commit=aa6498f`，与全端切换提交一致。

### App 内部

- `console/public/brand-mark.png` 与毛发源图 `assets/brand/fur/logo-fur-mark-1024.png` 的 256px MAE = 2.81。
- `app/src/main/res/drawable-nodpi/ic_onboard_shield.png` 与同一源图 MAE = 2.36。
- Console 顶栏、首启页、Android onboarding 均引用上述资源；旧扁平 `ic_onboard_shield.xml` 已删除。

### 商店 / 网站

- `assets/brand/play-store-icon-512.png`、`store/icon-512.png`、`site/privacy/assets/icon.png` 目检均为毛绒盾，非旧扁平图标。

## 判定

安装包、程序图标、app 内部与商店图均已替换为毛发 3D 版本，可复现验证。T08753 标记 `done + verified=true`。毛尖随机排布属 AI 生成质量范畴，保留 4K 原图与特写供后续品牌微调。
