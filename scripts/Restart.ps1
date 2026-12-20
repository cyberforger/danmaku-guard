$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Launcher.ps1')
Set-Location -LiteralPath $script:ProjectRoot

$current = Get-GuardStatus
if ($current) {
    $busy = @($current.jobs | Where-Object { $_.state -in @('queued', 'processing') })
    if ($busy.Count -gt 0 -or $current.pending_jobs -gt 0) {
        Write-Host 'AI filtering tasks are still running. Please retry after they finish.'
        exit 1
    }
    $token = Get-GuardToken
    Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:17861/api/shutdown' `
        -Headers @{ 'X-Guard-Token' = $token } -ContentType 'application/json' -Body '{}' -TimeoutSec 5 | Out-Null
    $closed = $false
    for ($i = 0; $i -lt 60; $i++) {
        if (@(Get-GuardListeners).Count -eq 0) { $closed = $true; break }
        Start-Sleep -Milliseconds 100
    }
    if (-not $closed) { Repair-GuardOrphan }
    Start-Sleep -Milliseconds 400
}
& (Join-Path $PSScriptRoot 'Start.ps1')
