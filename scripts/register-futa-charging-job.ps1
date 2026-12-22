# Controls the importer for the Windows account that signs in to FUTA EV.
[CmdletBinding()]
param(
    [ValidateSet('Start', 'Stop', 'Status')]
    [string]$Mode = 'Start',
    [ValidateRange(5, 715)]
    [int]$IntervalMinutes = 10
)

$ErrorActionPreference = 'Stop'
$regularTaskName = 'FUTA EV - Dong bo pin'
$closingTaskName = 'FUTA EV - Chot pin 08h'
$taskNames = @($regularTaskName, $closingTaskName)

if ($Mode -eq 'Stop') {
    foreach ($name in $taskNames) {
        $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        if ($task -and $task.Settings.Enabled) {
            Disable-ScheduledTask -InputObject $task | Out-Null
        }
    }
    Write-Output 'Schedules disabled. A sync already in progress may finish.'
    return
}

if ($Mode -eq 'Status') {
    foreach ($name in $taskNames) {
        $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        if (!$task) {
            [pscustomobject]@{ Task = $name; State = 'Not installed' }
            continue
        }
        $info = $task | Get-ScheduledTaskInfo
        [pscustomobject]@{
            Task = $name
            State = $task.State
            Interval = $task.Triggers.Repetition.Interval
            NextRun = $info.NextRunTime
            LastRun = $info.LastRunTime
            LastResult = $info.LastTaskResult
        }
    }
    return
}

$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'sync-futa-charging.mjs'
$config = Join-Path $root '.env.futa-charging.local'
if (!(Test-Path -LiteralPath $config)) { throw 'Missing .env.futa-charging.local on the sync computer.' }

$action = New-ScheduledTaskAction -Execute $node -Argument "--env-file=`"$config`" `"$script`" --scheduled" -WorkingDirectory $root
$vietnamOffset = [TimeSpan]::FromHours(7)
$now = [DateTimeOffset]::UtcNow.ToOffset($vietnamOffset)
$shiftDate = $now.Date
if ($now.Hour -lt 8) { $shiftDate = $shiftDate.AddDays(-1) }
$regularStart = [DateTimeOffset]::new($shiftDate.AddHours(20), $vietnamOffset)
$trigger = New-ScheduledTaskTrigger -Daily -At $regularStart.LocalDateTime
$trigger.StartBoundary = $regularStart.ToString('yyyy-MM-ddTHH:mm:sszzz')
# Keep the four-minute regular run clear of the 08:00 closing export.
$repetition = New-ScheduledTaskTrigger -Once -At $regularStart.LocalDateTime -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes) -RepetitionDuration (New-TimeSpan -Hours 11 -Minutes 56)
$trigger.Repetition = $repetition.Repetition
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 9) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$regularSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
Register-ScheduledTask -TaskName $regularTaskName -Action $action -Trigger $trigger -Settings $regularSettings -Principal $principal -Description "Sync FUTA EV every $IntervalMinutes minutes during the overnight shift." -Force | Out-Null
$closingAction = New-ScheduledTaskAction -Execute $node -Argument "--env-file=`"$config`" `"$script`" --scheduled --close-shift" -WorkingDirectory $root
$closingStart = $regularStart.AddHours(12)
$closingTrigger = New-ScheduledTaskTrigger -Daily -At $closingStart.LocalDateTime
$closingTrigger.StartBoundary = $closingStart.ToString('yyyy-MM-ddTHH:mm:sszzz')
Register-ScheduledTask -TaskName $closingTaskName -Action $closingAction -Trigger $closingTrigger -Settings $settings -Principal $principal -Description 'Reconcile the full FUTA EV charging shift at 08:00 Vietnam time.' -Force | Out-Null
if ($now -ge $regularStart -and $now -lt $closingStart.AddMinutes(-4)) {
    Start-ScheduledTask -TaskName $regularTaskName
}
Write-Output "FUTA EV scheduled every $IntervalMinutes minutes from 20:00, with shift closing at 08:00 Vietnam time."
