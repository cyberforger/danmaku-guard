$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Launcher.ps1')
try {
    $token = Get-GuardToken
    Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:17861/api/shutdown' `
        -Headers @{ 'X-Guard-Token' = $token } -ContentType 'application/json' -Body '{}' -TimeoutSec 5 | Out-Null
    Write-Host 'Danmaku Guard stopped. Disable the proxy in Kazumi before watching without this tool.'
} catch {
    Write-Host 'Danmaku Guard is not running or could not be stopped. Check the control page.'
    exit 1
}
