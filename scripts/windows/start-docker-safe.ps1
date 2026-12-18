# Runs at logon instead of Docker's own autostart.
# After a Windows restart Docker Desktop leaves a stale engine.sock that crashes it
# with a "Reset to factory defaults" dialog (which wipes all LuminaRead data).
# Windows can't delete that socket file, but WSL can.
$log = "$env:USERPROFILE\LuminaRead-backups\startup.log"
$sock = "/mnt/c/Users/$env:USERNAME/AppData/Local/docker-secrets-engine/engine.sock"
if (-not (Get-Process "Docker Desktop" -ErrorAction SilentlyContinue)) {
    wsl.exe -d Ubuntu -- rm -f $sock
    Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
    Add-Content $log "$(Get-Date -Format s) cleared socket, started Docker Desktop"
} else {
    Add-Content $log "$(Get-Date -Format s) Docker Desktop already running, nothing done"
}
