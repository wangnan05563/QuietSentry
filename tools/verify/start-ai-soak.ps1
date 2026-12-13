param(
  [int]$Minutes = 1440,
  [int]$IntervalMs = 120000,
  [string]$Csv = "D:\code\QuietSentry\docs\evidence\t08567\soak-24h.csv",
  [string]$Log = "D:\code\QuietSentry\docs\evidence\t08567\soak-24h.log"
)

$ErrorActionPreference = "Stop"
Set-Location "D:\code\QuietSentry\console"

if (-not $env:AGNES_API_KEY) { throw "AGNES_API_KEY 未设置" }
if (-not $env:HTTPS_PROXY) { throw "HTTPS_PROXY 未设置（云 VLM 需要本地代理）" }

$env:SOAK_MINUTES = "$Minutes"
$env:SOAK_INTERVAL_MS = "$IntervalMs"
$env:SOAK_CSV = $Csv
$env:NODE_OPTIONS = "--use-env-proxy"

& node .\node_modules\vitest\vitest.mjs run src/ai/perf-soak.test.ts *>&1 |
  Tee-Object -FilePath $Log -Append
