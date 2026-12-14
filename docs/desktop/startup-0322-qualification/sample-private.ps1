$ErrorActionPreference='Stop'
'READY'
$rootPid=[int][Console]::ReadLine()
$clock=[Diagnostics.Stopwatch]::StartNew()
while ($clock.ElapsedMilliseconds -lt 60000) {
  $sample=$clock.ElapsedMilliseconds
  $processes=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId
  $owned=[Collections.Generic.HashSet[int]]::new()
  [void]$owned.Add($rootPid)
  do {
    $count=$owned.Count
    foreach ($p in $processes) {
      if ($owned.Contains([int]$p.ParentProcessId)) { [void]$owned.Add([int]$p.ProcessId) }
    }
  } until ($owned.Count -eq $count)
  $members=@(Get-Process -Id @($owned) -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -in @('vaultor-next','msedgewebview2') })
  $root=@($members | Where-Object { $_.Id -eq $rootPid -and $_.ProcessName -eq 'vaultor-next' })
  if ($root.Count -eq 1) {
    $web=@($members | Where-Object ProcessName -eq msedgewebview2)
    [ordered]@{ms=$sample;privateBytes=($members | Measure-Object PrivateMemorySize64 -Sum).Sum;webViews=$web.Count} | ConvertTo-Json -Compress
  }
  $sleep=500-($clock.ElapsedMilliseconds-$sample)
  if ($sleep -gt 0) { Start-Sleep -Milliseconds $sleep }
}
