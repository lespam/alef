# One-time setup: safe Docker start at logon + daily LuminaRead backup.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ps = "powershell.exe"
$common = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File"

# Docker's own autostart would race our fix, so our task starts Docker instead.
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Docker Desktop" -ErrorAction SilentlyContinue

$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

$a1 = New-ScheduledTaskAction -Execute $ps -Argument "$common `"$here\start-docker-safe.ps1`""
$t1 = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName "LuminaRead - Start Docker safely" -Action $a1 -Trigger $t1 -Settings $settings -Force | Out-Null

$a2 = New-ScheduledTaskAction -Execute $ps -Argument "$common `"$here\backup-luminaread.ps1`""
$t2 = New-ScheduledTaskTrigger -Daily -At "9:00PM"
Register-ScheduledTask -TaskName "LuminaRead - Daily backup" -Action $a2 -Trigger $t2 -Settings $settings -Force | Out-Null

Get-ScheduledTask -TaskName "LuminaRead*" | Select-Object TaskName, State
"Docker autostart entry present: " + [bool](Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Docker Desktop" -ErrorAction SilentlyContinue)
