# Registers the importer for the Windows account that signs in to FUTA EV.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'sync-futa-charging.mjs'
$config = Join-Path $root '.env.futa-charging.local'
if (!(Test-Path -LiteralPath $config)) { throw 'Thiếu .env.futa-charging.local trên máy đồng bộ.' }

$action = New-ScheduledTaskAction -Execute $node -Argument "--env-file=`"$config`" `"$script`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 9) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
Register-ScheduledTask -TaskName 'FUTA EV - Dong bo pin' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Xuất Excel FUTA EV và gửi SOC về Bảng tài mỗi 10 phút.' -Force
