# T08605 最终 NSIS 安装包 SBOM 补做（2026-12-08）

## 目的与结论

补齐 `security-recheck-2026-12-08.md` 第 3 项缺口：不再依赖本地重建，直接对 GitHub Release 的最终 NSIS 安装包取证，生成按产物 SHA256 绑定的 CycloneDX SBOM，并对 475 个组件执行 OSV 查询。

结论：**最终安装包 SBOM 已完成（锁文件级、按产物哈希绑定）**；依赖告警与源锁文件扫描一致，仍为 5 条 Rust 生产依赖、npm 生产依赖 0 条。安装包外层签名存在但证书链不受信任，不能作为发布信任链证据。

## 最终产物

| 项 | 值 |
|---|---|
| Release | `v0.1.0-20261203.2` |
| 资产 | `QuietSentry-Console-0.1.0-20261203.2-x64-setup.exe` |
| URL | `https://github.com/wangnan05563/QuietSentry/releases/download/v0.1.0-20261203.2/QuietSentry-Console-0.1.0-20261203.2-x64-setup.exe` |
| 大小 | 3,373,448 bytes |
| SHA256 | `ACF4F7CD63A0FC9CA5743B114A6DCF9D9DF6CE1FB1950E312AF9E32D5967A6B7` |
| 文件版本 | `0.1.0-20261203.2` |
| 产品名 | `QuietSentry Console` |

## NSIS 解包结果

- 下载后先在 `DESKTOP-N204S3J` 上用 7-Zip 25.01 解包；`7zr` 精简版不支持 NSIS，报 `Cannot open the file as archive`，已改用完整 `7z.exe`。
- 解包共 7 个文件、13,628,798 bytes，主体为：

```
quietsentry-console.exe                 13,528,064 bytes
$PLUGINSDIR/nsis_tauri_utils.dll            29,184 bytes
$PLUGINSDIR/modern-wizard.bmp               26,494 bytes
$PLUGINSDIR/NSISdl.dll                      15,360 bytes
$PLUGINSDIR/System.dll                      12,288 bytes
$PLUGINSDIR/nsDialogs.dll                    9,728 bytes
$PLUGINSDIR/StartMenu.dll                    7,680 bytes
```

- 内嵌主体 `quietsentry-console.exe`：
  - SHA256 `017028B988B29BC6E6229D21D3CE89D79CA11F00EE99DB78AF91C540947112A8`
  - 文件版本 `0.1.0-20261203.2`，产品 `QuietSentry Console`，公司 `quietsentry`
  - Authenticode：`NotSigned`

## 签名检查

- 外层安装包 Authenticode 状态：`UnknownError`。
- 状态消息：`已处理证书链，但是在不受信任提供程序信任的根证书中终止。`
- 签名者与颁发者均为 `CN=QuietSentry Code`（自签名），指纹 `4E64C6C1921DA48082192AA306030BA119C51D82`，有效期 2026-12-02 至 2031-12-02。
- 判断：安装包有自签名代码签名，但根证书不受 Windows 信任，SmartScreen/企业分发会告警；**不能把该签名当作可信发布链证据**。这是本轮新发现的发布配置风险，不是功能缺陷。

## SBOM 方法与结果

- 工具：`npm sbom` 10.9.8 生成 npm 生产依赖 CycloneDX 1.5；`Cargo.lock` 解析补齐 Rust 组件；合并为单一 SBOM。
- SBOM 文件：`docs/evidence/t08605/nsis-sbom-0.1.0-20261203.2.cdx.json`
- 组件数：475（Cargo 470、npm 生产 5），全部带 purl；无重复 `bom-ref`，无缺失 name/version。
- 绑定字段：`metadata.properties` 写入安装包 SHA256、大小、URL、签名状态、内嵌 exe SHA256/大小/版本。
- OSV 查询：`POST https://api.osv.dev/v1/querybatch`，475 个组件逐一查询；命中 5 个组件、5 条 advisory：

| 组件 | 版本 | Advisory | 说明 |
|---|---|---|---|
| chrono | 0.4.45 | RUSTSEC-2026-0543 | 无人维护 |
| crypto-bigint | 0.5.5 | RUSTSEC-2026-0387 | 常量时间操作存在时序变异 |
| libsqlite3-sys | 0.30.1 | RUSTSEC-2026-0459 | 通过 SQLite CVE-2026-119375 |
| serde_json | 1.0.154 | RUSTSEC-2026-0649 | RawValue 反序列化跳过校验 |
| serde_json | 1.0.154 | RUSTSEC-2026-0650 | 不可信输入解析可能栈溢出 |

- npm 生产依赖 0 条；开发依赖 15 条仍不随安装包发布。
- 摘要文件：`docs/evidence/t08605/osv-sbom-summary.txt`

## 边界（不伪造通过）

1. 该 SBOM 是**锁文件级**依赖清单，不是对 PE 内部符号的反编译；Rust release 二进制不保留 crate 版本元数据，二进制内部枚举不可行。用官方 Release 资产 SHA256 与内嵌 exe SHA256 做绑定，保证清单对应最终产物。
2. 自签名证书不受信任，只记录为发布风险，不据此判定安装包被篡改。
3. 真实云模型账号、Console 生产包运行期抓包、第三方外部渗透仍未完成；T08605 仍保持 `todo`，不标 verified。
