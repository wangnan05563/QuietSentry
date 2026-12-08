# T08605 真实 DeepSeek 云 VLM 验证（2026-12-08）

## 目的

用真实云账号验证 QuietSentry 的云模型路径：端点 `https://api.deepseek.com/v1`、模型 `deepseek-flash`。本轮只验证生产代码里的 `ModelGateway` + `VlmEngine` 路径，不把密钥写入仓库、日志或截图。

## 账号与模型

- `GET https://api.deepseek.com/v1/models` 返回 200。
- 模型 `deepseek-flash`：`DeepSeek-V4.1-Flash`，上下文 1,048,576 tokens，输入模态 `text,image`，支持视觉。
- API Key 仅通过进程环境变量 `DEEPSEEK_API_KEY` 注入测试进程；测试结束后清除。证据日志中已检索不到 `sk-`、`Bearer`、`Authorization`。

## 生产代码路径测试

测试文件：`console/src/ai/cloud-live.test.ts`（无密钥时 skip，不阻塞普通测试集）。

- 模型配置：`id=cloud-deepseek`、`baseUrl=https://api.deepseek.com/v1`、`model=deepseek-flash`、`privacy=cloud`、`capabilities.vision=true`。
- 场景策略：`cloud_allowed`。
- 真实帧：`docs/evidence/t08603/device-camera-frame-2026-12-08.jpg`，720×1280，作为 data URL 送入。
- 未授权分支：`VlmEngine(gateway, () => false)` 调用被 `routeModel` 拒绝，错误码 `no_model`；包装后的 fetch 计数为 **0 次网络请求**。
- 授权分支：`VlmEngine(gateway, () => true)` 调用成功，fetch 计数 **1 次**，请求 URL 为 `https://api.deepseek.com/v1/chat/completions`。

实测结果：

```json
{
  "modelId": "cloud-deepseek",
  "latencyMs": 1406,
  "costCny": 0.000923,
  "raw": {
    "summary": "画面过暗且逆光，仅见门口亮光与模糊轮廓，无法确认是否出现陌生人。",
    "labels": ["stranger"],
    "confidence": 0.3,
    "evidence_indices": [0, 1]
  }
}
```

原始测试输出：`docs/evidence/t08605/deepseek-cloud-vlm-output.txt`。

全量测试：`npm test` 通过 `49 files / 308 tests`，云测试在无密钥时 skip（`1 skipped`），普通测试集不受影响。

## 结论与边界

- **真实云账号、真实云 VLM 调用已成功**：模型能接收设备帧并返回结构化 JSON；未授权时确实 0 次网络请求，授权时才发出 1 次请求。
- 云模型对这张暗光帧给出“无法确认”的低置信度结果（labels 含 `stranger`，confidence 0.3），与本地 VLM 的“没有陌生人”不一致；这是模型差异，不伪造统一结论。
- **未完成端到端 GUI 确认**：当前 `App.tsx` 构造 `AiRuntime` 时没有传 `apiKey`，也没有传 `cloudAuthorized`；Rust 的 `read_ai_key` 仍是 `dead_code` 且未注册为 Tauri 命令。也就是说，生产 UI 目前无法读取已保存的云密钥并完成“逐次确认后上传”。本轮验证的是生产核心网关路径，不是 UI 端到端路径。
- 因上述 UI 接线缺口，T08605 仍保持 `todo`，不标 verified；云账号缺口由“无账号”缩小为“核心路径已验证、UI 逐次授权未接线”。
