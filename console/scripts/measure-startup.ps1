param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [int]$Runs = 30,
  [int]$TimeoutMs = 60000,
  [bool]$Warmup = $true,
  [string]$BootMetricPath = (Join-Path $env:APPDATA "com.quietsentry.console\boot-metric.json")
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $ExePath)) { throw "找不到可执行文件：$ExePath" }

$samples = New-Object System.Collections.Generic.List[double]
$wallSamples = New-Object System.Collections.Generic.List[double]
$failures = 0

function Read-Metric([string]$Path) {
  for ($attempt = 0; $attempt -lt 5; $attempt++) {
    try {
      $raw = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
      if (-not [string]::IsNullOrWhiteSpace($raw)) { return ($raw | ConvertFrom-Json) }
    } catch { }
    Start-Sleep -Milliseconds 100
  }
  return $null
}

function Stop-QuietSentry([System.Diagnostics.Process]$Process) {
  if ($null -ne $Process -and -not $Process.HasExited) {
    Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
    $Process.WaitForExit(5000) | Out-Null
  }
}

if ($Warmup) {
  if (Test-Path -LiteralPath $BootMetricPath) { Remove-Item -LiteralPath $BootMetricPath -Force -ErrorAction SilentlyContinue }
  $warm = [System.Diagnostics.Process]::Start($ExePath)
  $warmDeadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $warmDeadline) {
    if ($warm.HasExited -or (Test-Path -LiteralPath $BootMetricPath)) { break }
    Start-Sleep -Milliseconds 20
  }
  Stop-QuietSentry $warm
  Start-Sleep -Milliseconds 500
}

for ($index = 1; $index -le $Runs; $index++) {
  if (Test-Path -LiteralPath $BootMetricPath) { Remove-Item -LiteralPath $BootMetricPath -Force -ErrorAction SilentlyContinue }
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $process = [System.Diagnostics.Process]::Start($ExePath)
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $ready = $false
  while ([DateTime]::UtcNow -lt $deadline) {
    if ($process.HasExited) { break }
    if (Test-Path -LiteralPath $BootMetricPath) {
      $metric = Read-Metric $BootMetricPath
      if ($null -ne $metric -and $null -ne $metric.elapsedMs) {
        $samples.Add([double]$metric.elapsedMs)
        $watch.Stop()
        $wallSamples.Add($watch.Elapsed.TotalMilliseconds)
        $ready = $true
        break
      }
    }
    Start-Sleep -Milliseconds 20
  }
  if (-not $ready) { $failures++ }
  Stop-QuietSentry $process
  Start-Sleep -Milliseconds 250
}

$sorted = @($samples | Sort-Object)
$wallSorted = @($wallSamples | Sort-Object)
$p50 = if ($sorted.Count) { $sorted[[Math]::Min($sorted.Count - 1, [Math]::Ceiling($sorted.Count * 0.5) - 1)] } else { 0 }
$p95 = if ($sorted.Count) { $sorted[[Math]::Min($sorted.Count - 1, [Math]::Ceiling($sorted.Count * 0.95) - 1)] } else { 0 }
$max = if ($sorted.Count) { $sorted[-1] } else { 0 }
$wallP95 = if ($wallSorted.Count) { $wallSorted[[Math]::Min($wallSorted.Count - 1, [Math]::Ceiling($wallSorted.Count * 0.95) - 1)] } else { 0 }
$report = [ordered]@{
  exe = (Resolve-Path -LiteralPath $ExePath).Path
  runs = $Runs
  samples = $sorted.Count
  failures = $failures
  metric = "native process start -> first requestAnimationFrame; boot-metric.elapsedMs"
  p50Ms = [Math]::Round($p50, 1)
  p95Ms = [Math]::Round($p95, 1)
  maxMs = [Math]::Round($max, 1)
  wallP95Ms = [Math]::Round($wallP95, 1)
  pass = ($failures -eq 0 -and $sorted.Count -gt 0 -and $p95 -le 2000 -and $max -le 3000)
  budget = @{ p95Ms = 2000; maxMs = 3000 }
}
$report | ConvertTo-Json -Depth 4
@($samples) | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $PSScriptRoot "startup-samples.json") -Encoding UTF8

