param(
  [string]$ProcessName = "quietsentry-console",
  [int]$DurationMinutes = 30,
  [int]$IntervalSeconds = 5
)

$ErrorActionPreference = "Stop"
$process = Get-Process -Name $ProcessName -ErrorAction Stop | Select-Object -First 1
$cores = [Environment]::ProcessorCount
$duration = [TimeSpan]::FromMinutes($DurationMinutes)
$samples = New-Object System.Collections.Generic.List[object]
$lastCpu = $process.TotalProcessorTime
$lastAt = [DateTime]::UtcNow
$startedAt = [DateTime]::UtcNow

while (([DateTime]::UtcNow - $startedAt) -lt $duration) {
  Start-Sleep -Seconds $IntervalSeconds
  $process.Refresh()
  if ($process.HasExited) { throw "进程已退出，资源采样中止。" }
  $now = [DateTime]::UtcNow
  $cpuSeconds = ($process.TotalProcessorTime - $lastCpu).TotalSeconds
  $elapsed = ($now - $lastAt).TotalSeconds
  $cpuPercent = if ($elapsed -gt 0) { ($cpuSeconds / $elapsed / $cores) * 100 } else { 0 }
  $workingSetMb = [Math]::Round($process.WorkingSet64 / 1MB, 1)
  $samples.Add([pscustomobject]@{ at = $now.ToString("o"); cpuPercent = [Math]::Round($cpuPercent, 2); workingSetMb = $workingSetMb })
  $lastCpu = $process.TotalProcessorTime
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
  cores = $cores
  durationMinutes = $DurationMinutes
  samples = $samples.Count
  avgCpuPercent = $avgCpu
  p95CpuPercent = $p95Cpu
  maxCpuPercent = $maxCpu
  maxWorkingSetMb = $maxMem
  pass = ($avgCpu -le 15 -and $maxMem -le 600)
  budget = @{ avgCpuPercent = 15; maxWorkingSetMb = 600 }
}
$report | ConvertTo-Json -Depth 4
$samples | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $PSScriptRoot "resource-samples.json") -Encoding UTF8
