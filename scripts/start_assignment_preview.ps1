# Starts only the isolated preview on this PC. No school data or online service.
param([int]$Port=43260)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$storage = Join-Path $root 'storage_exp\assignment_preview_20261216'
if ($Port -lt 1024 -or $Port -gt 65535 -or $Port -in 3000,3001) { throw 'Choose a separate preview port.' }
$listen = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listen) {
    try {
        $info = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/assignment-preview-info" -TimeoutSec 2
        if ($info.preview -eq $true) { Write-Output "http://127.0.0.1:$Port/teacher"; return }
    } catch {}
    throw 'Another process is using this preview port.'
}
New-Item -ItemType Directory -Path $storage -Force | Out-Null
$env:HOST='127.0.0.1'
$env:PORT=[string]$Port
$env:STORAGE_DIR=$storage
$env:HOMEWORK_PREVIEW='1'
$env:HOMEWORK_PREVIEW_PIN='431726'
$env:PET_SERVER_URL='http://127.0.0.1:1'
$env:PET_INTEGRATION_ENABLED='0'
$node=(Get-Command node -CommandType Application | Select-Object -First 1).Source
& $node 'scripts/assignment_preview_seed.cjs'
if ($LASTEXITCODE -ne 0) { throw 'Preview initialization failed.' }
$proc=Start-Process -FilePath $node -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $storage 'server.out.log') -RedirectStandardError (Join-Path $storage 'server.err.log')
for ($i=0;$i -lt 30;$i++) {
    try {
        $info=Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/assignment-preview-info" -TimeoutSec 2
        if ($info.preview -eq $true) {
            Set-Content -LiteralPath (Join-Path $storage 'preview.pid') -Value $proc.Id -Encoding ascii
            Write-Output "http://127.0.0.1:$Port/teacher"
            return
        }
    } catch {}
    if($proc.HasExited){throw 'Preview server stopped; see its log in storage_exp.'}
    Start-Sleep -Milliseconds 200
}
throw 'Preview is not responding.'
