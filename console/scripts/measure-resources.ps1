param(
  [string]$ProcessName = "quietsentry-console",
  [int]$ProcessId = 0,
  [int]$DurationMinutes = 30,
  [int]$IntervalSeconds = 5
)

$ErrorActionPreference = "Stop"
$main = if ($ProcessId -gt 0) {
  Get-Process -Id $ProcessId -ErrorAction Stop
} else {
  Get-Process -Name $ProcessName -ErrorAction Stop | Select-Object -First 1
}
$mainStartedAt = $main.StartTime.AddSeconds(-5)
$cores = [Environment]::ProcessorCount
$duration = [TimeSpan]::FromMinutes($DurationMinutes)
$samples = New-Object System.Collections.Generic.List[object]

function Get-CpuByPid([object[]]$Processes) {
  $map = @{}
  foreach ($proc in $Processes) { $map[$proc.Id] = $proc.TotalProcessorTime.TotalSeconds }
  return $map
}

function Get-ProcessTree([System.Diagnostics.Process]$Main) {
  # Tauri's WebView2 broker exits immediately after spawning the real browser
  # process, so parent-chain walking cannot reach the webview helpers. Instead
  # bind WebView2 helpers by the app's startup window. The window is bounded so
  # helpers from a second console instance started later are never counted in.
  $startFloor = $Main.StartTime.AddSeconds(-5)
  $startCeiling = $Main.StartTime.AddSeconds(90)
  $tree = @($Main)
  $tree += @(Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue | Where-Object {
    $_.StartTime -ge $startFloor -and $_.StartTime -le $startCeiling
  })
  return @($tree)
}

$tree = Get-ProcessTree $main
$lastCpuByPid = Get-CpuByPid $tree
$lastAt = [DateTime]::UtcNow
$startedAt = [DateTime]::UtcNow
$lastTreeRefresh = $startedAt

while (([DateTime]::UtcNow) -lt $startedAt.Add($duration)) {
  Start-Sleep -Seconds $IntervalSeconds
  if (([DateTime]::UtcNow - $lastTreeRefresh).TotalSeconds -ge 60) {
    $tree = Get-ProcessTree $main
    $lastTreeRefresh = [DateTime]::UtcNow
  }
  $live = @($tree | Where-Object { -not $_.HasExited })
  if (-not $live.Count) { throw "进程已退出，资源采样中止。" }
  $now = [DateTime]::UtcNow
  $cpuByPid = Get-CpuByPid $live
  $cpuSeconds = 0.0
  foreach ($pidValue in $cpuByPid.Keys) {
    if ($lastCpuByPid.ContainsKey($pidValue)) { $cpuSeconds += [Math]::Max(0, $cpuByPid[$pidValue] - $lastCpuByPid[$pidValue]) }
  }
  $elapsed = ($now - $lastAt).TotalSeconds
  $cpuPercent = if ($elapsed -gt 0) { ($cpuSeconds / $elapsed / $cores) * 100 } else { 0 }
  $workingSetMb = [Math]::Round((($live | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
  $samples.Add([pscustomobject]@{
    at = $now.ToString("o")
    cpuPercent = [Math]::Round($cpuPercent, 2)
    workingSetMb = $workingSetMb
    processCount = $live.Count
  })
  $lastCpuByPid = $cpuByPid
  $lastAt = $now
}

$sortedCpu = @($samples | Sort-Object cpuPercent)
$sortedMem = @($samples | Sort-Object workingSetMb)
$avgCpu = [Math]::Round(($samples | Measure-Object cpuPercent -Average).Average, 2)
$p95Cpu = if ($sortedCpu.Count) { $sortedCpu[[Math]::Min($sortedCpu.Count - 1, [Math]::Ceiling($sortedCpu.Count * 0.95) - 1)].cpuPercent } else { 0 }
$maxCpu = if ($sortedCpu.Count) { $sortedCpu[-1].cpuPercent } else { 0 }
$maxMem = if ($sortedMem.Count) { $sortedMem[-1].workingSetMb } else { 0 }
$report = [ordered]@{
  process = $ProcessName
  scope = "main + msedgewebview2 siblings started together (webview process tree)"
  cores = $cores
  durationMinutes = $DurationMinutes
  samples = $samples.Count
  processCount = ($samples | Select-Object -Last 1).processCount
  avgCpuPercent = $avgCpu
  p95CpuPercent = $p95Cpu
  maxCpuPercent = $maxCpu
  maxWorkingSetMb = $maxMem
  pass = ($avgCpu -le 15 -and $maxMem -le 600)
  budget = @{ avgCpuPercent = 15; maxWorkingSetMb = 600 }
}
$report | ConvertTo-Json -Depth 4
$samples | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $PSScriptRoot "resource-samples.json") -Encoding UTF8



