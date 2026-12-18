# Registers the importer for the Windows account that signs in to FUTA EV.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'sync-futa-charging.mjs'
$config = Join-Path $root '.env.futa-charging.local'
if (!(Test-Path -LiteralPath $config)) { throw 'Missing .env.futa-charging.local on the sync computer.' }

$action = New-ScheduledTaskAction -Execute $node -Argument "--env-file=`"$config`" `"$script`" --scheduled" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 9) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
Register-ScheduledTask -TaskName 'FUTA EV - Dong bo pin' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Export FUTA EV charging Excel and sync SOC every 10 minutes.' -Force
