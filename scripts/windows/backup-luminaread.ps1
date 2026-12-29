# Daily copy of LuminaRead's data (database with annotations/notes/metadata, PDFs, audio).
# Keeps the last 14 copies in %USERPROFILE%\LuminaRead-backups.
$dir = "$env:USERPROFILE\LuminaRead-backups"; $log = "$dir\backup.log"
New-Item -ItemType Directory -Force $dir | Out-Null
$stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
$c = "luminaread-backend-1"
docker info *> $null
if ($LASTEXITCODE -ne 0) { Add-Content $log "$(Get-Date -Format s) skipped: Docker not running"; exit 1 }
$py = "import sqlite3,tarfile,os;s=sqlite3.connect('/data/luminaread.db');d=sqlite3.connect('/tmp/luminaread.db');s.backup(d);d.close();t=tarfile.open('/tmp/lumina-backup.tar.gz','w:gz');t.add('/tmp/luminaread.db','luminaread.db');[t.add('/data/'+x,x) for x in ('documents','audio') if os.path.exists('/data/'+x)];t.close()"
docker exec $c python -c $py
if ($LASTEXITCODE -ne 0) { Add-Content $log "$(Get-Date -Format s) FAILED creating backup"; exit 1 }
docker cp "${c}:/tmp/lumina-backup.tar.gz" "$dir\luminaread-$stamp.tar.gz"
docker exec $c rm -f /tmp/lumina-backup.tar.gz /tmp/luminaread.db
Get-ChildItem $dir -Filter "luminaread-*.tar.gz" | Sort-Object Name -Descending | Select-Object -Skip 14 | Remove-Item
Add-Content $log "$(Get-Date -Format s) ok luminaread-$stamp.tar.gz"
