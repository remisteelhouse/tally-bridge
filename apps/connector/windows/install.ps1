# Installs the TallyBridge connector so it starts with Windows and restarts if it stops.
# Run in PowerShell as administrator, from the folder holding connector.cjs.
#Requires -RunAsAdministrator
$ErrorActionPreference = "Stop"
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "Node.js 22 or newer is needed. Install it from https://nodejs.org and run this again." }
if ([int]((& $node -v).TrimStart("v").Split(".")[0]) -lt 22) { throw "Node.js 22 or newer is needed. This computer has $(& $node -v)." }

$dir = Join-Path $env:ProgramFiles "TallyBridge"
$data = Join-Path $env:ProgramData "TallyBridge"
$task = "TallyBridge Connector"
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
New-Item -ItemType Directory -Force $dir, $data | Out-Null
Copy-Item (Join-Path $PSScriptRoot "connector.cjs") $dir -Force

# The data folder holds the token: only administrators and the service may read it.
icacls $data /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-19:(OI)(CI)M" | Out-Null

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$dir\connector.cjs`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "LOCALSERVICE" -LogonType ServiceAccount
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep 3
Start-Process "http://localhost:4010"
Write-Host "Installed. Finish setup at http://localhost:4010"
