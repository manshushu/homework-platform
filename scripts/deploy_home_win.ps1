param(
    [string]$RemoteHost = 'home-win',
    [switch]$SkipTests,
    [switch]$DryRun,
    [switch]$SyncPilotAssets
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

# 1. Require clean git working tree
$dirty = git status --porcelain
if ($LASTEXITCODE -ne 0) {
    throw 'git status check failed'
}
if ($dirty) {
    Write-Host 'Working tree is not clean. Commit or stash changes before deploying:' -ForegroundColor Red
    $dirty | ForEach-Object { Write-Host "  $_" }
    throw 'Aborting deploy due to dirty git working tree'
}

$shortHash = (git rev-parse --short HEAD).Trim()
if (-not $shortHash) {
    throw 'Failed to read current git commit hash'
}

# 2. Run regression tests unless explicitly skipped
if (-not $SkipTests) {
    Write-Host "Running npm test for commit $shortHash..." -ForegroundColor Cyan
    & npm test
    if ($LASTEXITCODE -ne 0) {
        throw 'npm test failed; aborting deploy'
    }
}

# 3. Collect tracked runtime files via git ls-files
$tracked = git ls-files
if ($LASTEXITCODE -ne 0) {
    throw 'git ls-files failed'
}

$deployFiles = $tracked | Where-Object {
    $_ -and
    $_ -notmatch '^(storage|node_modules|dist_update|scratch|_deploy_backups)/' -and
    $_ -ne 'server/data/roster.json' -and
    $_ -notmatch '\.bak$'
}

$ts = Get-Date -Format 'yyyyMMdd_HHmmss'
$tempBase = 'C:\Temp'
New-Item -ItemType Directory -Path $tempBase -Force | Out-Null

$zipName = "hw_deploy_${shortHash}_${ts}.zip"
$localZip = Join-Path $tempBase $zipName
$stageDir = Join-Path $env:TEMP "hw_stage_${shortHash}_${ts}"

if (Test-Path $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
if (Test-Path $localZip) { Remove-Item -LiteralPath $localZip -Force }

foreach ($rel in $deployFiles) {
    $src = Join-Path $RootDir $rel
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $stageDir $rel
    New-Item -ItemType Directory -Path (Split-Path $dst -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

Compress-Archive -Path (Join-Path $stageDir '*') -DestinationPath $localZip -CompressionLevel Optimal
Remove-Item -LiteralPath $stageDir -Recurse -Force

$zipSizeKB = [math]::Round((Get-Item -LiteralPath $localZip).Length / 1KB, 1)
Write-Host "Packed $($deployFiles.Count) tracked files for $shortHash ($zipSizeKB KB)" -ForegroundColor Green

if ($DryRun) {
    Remove-Item -LiteralPath $localZip -Force -ErrorAction SilentlyContinue
    Write-Host "DryRun complete for commit $shortHash." -ForegroundColor Yellow
    exit 0
}

# 4. Upload deploy archive (and optional pilot reference asset)
$mkCmd = "New-Item -ItemType Directory -Path 'C:\Temp' -Force | Out-Null"
$mkB64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($mkCmd))
& ssh $RemoteHost "powershell -NoProfile -EncodedCommand $mkB64" | Out-Null
if ($LASTEXITCODE -ne 0) {
    Remove-Item -LiteralPath $localZip -Force -ErrorAction SilentlyContinue
    throw "SSH connection to $RemoteHost failed"
}

& scp $localZip "${RemoteHost}:C:/Temp/${zipName}"
$scpZipCode = $LASTEXITCODE
Remove-Item -LiteralPath $localZip -Force -ErrorAction SilentlyContinue
if ($scpZipCode -ne 0) {
    throw "Failed to upload $zipName to $RemoteHost"
}

$pilotLocal = Join-Path $RootDir 'storage\references\pilot\a13-blank-v02.docx'
$pilotUploaded = $false
if ($SyncPilotAssets -and (Test-Path $pilotLocal)) {
    & scp $pilotLocal "${RemoteHost}:C:/Temp/a13-blank-v02.docx"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to upload pilot asset to $RemoteHost"
    }
    $pilotUploaded = $true
}

# 5. Execute remote deploy script (pure ASCII with Unicode char codes for Chinese paths)
$remotePs1Name = "remote_deploy_${shortHash}_${ts}.ps1"
$localRemotePs1 = Join-Path $env:TEMP $remotePs1Name
$pilotFlag = if ($pilotUploaded) { '$true' } else { '$false' }

$remoteBody = @"
`$ErrorActionPreference = 'Stop'
`$appName = -join ([char[]](0x4F5C,0x4E1A,0x6536,0x53D1,0x5E73,0x53F0))
`$appDir = "D:\`$appName"
`$zipPath = "C:\Temp\${zipName}"
`$pilotTmp = "C:\Temp\a13-blank-v02.docx"
`$syncPilot = ${pilotFlag}
`$ts = '${ts}'

if (-not (Test-Path `$appDir)) { throw "Missing appDir: `$appDir" }
if (-not (Test-Path `$zipPath)) { throw "Missing zipPath: `$zipPath" }

# Stop only HomeworkPlatformServer and its node/watchdog processes (never touch XiwoPetServer)
`$task = Get-ScheduledTask -TaskName 'HomeworkPlatformServer' -ErrorAction SilentlyContinue
if (`$task -and `$task.State -eq 'Running') {
    Stop-ScheduledTask -TaskName 'HomeworkPlatformServer'
    Start-Sleep -Seconds 2
}

`$procs = Get-CimInstance Win32_Process | Where-Object {
    (`$_.Name -match 'powershell|pwsh' -and `$_.CommandLine -like "*`$appName*run_service.ps1*") -or
    (`$_.Name -eq 'node.exe' -and `$_.CommandLine -like "*`$appName*server*index.js*")
}
foreach (`$p in `$procs) {
    Stop-Process -Id `$p.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1

# Backup DB
`$dbBackupDir = Join-Path `$appDir "storage\backups\upgrade_`$ts"
New-Item -ItemType Directory -Path `$dbBackupDir -Force | Out-Null
Get-ChildItem -Path (Join-Path `$appDir 'storage') -Filter 'homework_platform.db*' -File -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item -LiteralPath `$_.FullName -Destination (Join-Path `$dbBackupDir `$_.Name) -Force
}

# Backup existing program directories that will be overwritten
`$codeBackupDir = Join-Path `$appDir "_deploy_backups\deploy_`$ts"
foreach (`$sub in @('server', 'public', 'scripts', 'tests')) {
    `$srcSub = Join-Path `$appDir `$sub
    if (Test-Path `$srcSub) {
        `$dstSub = Join-Path `$codeBackupDir `$sub
        New-Item -ItemType Directory -Path `$dstSub -Force | Out-Null
        `$null = robocopy `$srcSub `$dstSub /MIR /NFL /NDL /NJH /NJS /NC /NS
    }
}
foreach (`$rf in @('package.json', 'CHANGELOG.md', 'AGENTS.md')) {
    `$srcFile = Join-Path `$appDir `$rf
    if (Test-Path `$srcFile) {
        Copy-Item -LiteralPath `$srcFile -Destination (Join-Path `$codeBackupDir `$rf) -Force
    }
}

# Extract archive over appDir (storage/ and node_modules/ untouched)
Expand-Archive -LiteralPath `$zipPath -DestinationPath `$appDir -Force

# Optional sync of pilot asset into storage/references/pilot
if (`$syncPilot -and (Test-Path `$pilotTmp)) {
    `$pilotDir = Join-Path `$appDir 'storage\references\pilot'
    New-Item -ItemType Directory -Path `$pilotDir -Force | Out-Null
    Copy-Item -LiteralPath `$pilotTmp -Destination (Join-Path `$pilotDir 'a13-blank-v02.docx') -Force
    Remove-Item -LiteralPath `$pilotTmp -Force -ErrorAction SilentlyContinue
}

# Remove decoupled source directories only when storage assets are already in place
`$storageWs = Join-Path `$appDir 'storage\worksheets'
`$storagePilot = Join-Path `$appDir 'storage\references\pilot\a13-blank-v02.docx'
if ((Test-Path `$storageWs) -and (Test-Path `$storagePilot)) {
    foreach (`$obsolete in @('server\data\worksheets', 'server\pilot', 'scripts\manage_service.ps1.bak')) {
        `$p = Join-Path `$appDir `$obsolete
        if (Test-Path `$p) { Remove-Item -LiteralPath `$p -Recurse -Force }
    }
}

# Syntax and module load verification
Push-Location `$appDir
try {
    foreach (`$f in @('server/index.js', 'server/db.js', 'server/classroomDb.js', 'server/utils/homeworkChecker.js', 'server/routes/assignments.js')) {
        & node -c `$f
        if (`$LASTEXITCODE -ne 0) { throw "Syntax check failed: `$f" }
    }
    & node -e "require('./server/db'); require('./server/classroomDb'); require('./server/utils/homeworkChecker'); require('./server/routes/assignments'); console.log('MODULE_LOAD_OK');"
    if (`$LASTEXITCODE -ne 0) { throw 'Module load check failed' }
} finally {
    Pop-Location
}

# Start HomeworkPlatformServer and verify /api/info and both scheduled tasks
Start-ScheduledTask -TaskName 'HomeworkPlatformServer'

`$infoStatus = 0
`$infoBody = ''
for (`$i = 0; `$i -lt 30; `$i++) {
    Start-Sleep -Milliseconds 500
    try {
        `$resp = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/info' -UseBasicParsing -TimeoutSec 3
        `$infoStatus = [int]`$resp.StatusCode
        `$infoBody = `$resp.Content
        if (`$infoStatus -eq 200) { break }
    } catch {}
}

`$hwTask = (Get-ScheduledTask -TaskName 'HomeworkPlatformServer').State
`$petTask = (Get-ScheduledTask -TaskName 'XiwoPetServer' -ErrorAction SilentlyContinue).State

Remove-Item -LiteralPath `$zipPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath `$PSCommandPath -Force -ErrorAction SilentlyContinue

Write-Output "COMMIT=${shortHash}"
Write-Output "DB_BACKUP=`$dbBackupDir"
Write-Output "CODE_BACKUP=`$codeBackupDir"
Write-Output "API_INFO_STATUS=`$infoStatus"
Write-Output "API_INFO_BODY=`$infoBody"
Write-Output "TASK_HOMEWORK=`$hwTask"
Write-Output "TASK_XIWOPET=`$petTask"

if (`$infoStatus -ne 200) { throw 'API /api/info did not return 200' }
"@

[IO.File]::WriteAllText($localRemotePs1, $remoteBody, [Text.Encoding]::ASCII)
& scp $localRemotePs1 "${RemoteHost}:C:/Temp/${remotePs1Name}"
$scpPs1Code = $LASTEXITCODE
Remove-Item -LiteralPath $localRemotePs1 -Force -ErrorAction SilentlyContinue
if ($scpPs1Code -ne 0) {
    throw "Failed to upload remote deploy script"
}

$execCmd = "powershell -NoProfile -ExecutionPolicy Bypass -File C:\Temp\${remotePs1Name}"
$execB64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($execCmd))
& ssh $RemoteHost "powershell -NoProfile -EncodedCommand $execB64"
if ($LASTEXITCODE -ne 0) {
    throw "Remote deploy failed with exit code $LASTEXITCODE"
}
