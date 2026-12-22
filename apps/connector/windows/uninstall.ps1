# Removes the connector. Its history in ProgramData\TallyBridge is kept: it prevents duplicate vouchers after a reinstall.
#Requires -RunAsAdministrator
Stop-ScheduledTask -TaskName "TallyBridge Connector" -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "TallyBridge Connector" -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item (Join-Path $env:ProgramFiles "TallyBridge") -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Removed."
