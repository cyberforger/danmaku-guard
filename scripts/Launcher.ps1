# Shared by Start / Restart. Never stop a listener unless its executable or
# venv launcher parent belongs to this exact project and runs `-m guard`.
$script:ProjectRoot = Split-Path -Parent $PSScriptRoot

function Get-GuardStatus {
    try {
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:17861/api/status' -TimeoutSec 1
        if ($resp.service -eq 'danmaku-guard') { return $resp }
    } catch {}
    return $null
}

function Get-GuardToken {
    $page = Invoke-WebRequest -Uri 'http://127.0.0.1:17861/' -UseBasicParsing -TimeoutSec 5
    $match = [regex]::Match($page.Content, '<meta\s+name="guard-token"\s+content="([^"]+)"')
    if (-not $match.Success) { throw 'Unexpected response from local Danmaku Guard service.' }
    return $match.Groups[1].Value
}

function Get-GuardListeners {
    return @(Get-NetTCPConnection -LocalPort 17860,17861 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
}

function Test-GuardProcessOwnership($proc, $parent, [string]$pythonPath) {
    if (-not $proc -or $proc.CommandLine -notmatch '(?:^|\s)-m\s+guard(?:\s|$)') { return $false }
    if ($proc.ExecutablePath -eq $pythonPath) { return $true }
    return ($parent -and $parent.ExecutablePath -eq $pythonPath -and
        $parent.CommandLine -match '(?:^|\s)-m\s+guard(?:\s|$)')
}

function Repair-GuardOrphan {
    for ($i = 0; $i -lt 5; $i++) {
        if (@(Get-GuardListeners).Count -eq 0 -or (Get-GuardStatus)) { return }
        Start-Sleep -Milliseconds 200
    }
    $pythonPath = Join-Path $script:ProjectRoot '.venv\Scripts\python.exe'
    $owned = @()
    foreach ($pidItem in @(Get-GuardListeners)) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $pidItem"
        $parent = if ($proc) {
            Get-CimInstance Win32_Process -Filter "ProcessId = $($proc.ParentProcessId)"
        } else { $null }
        if (-not (Test-GuardProcessOwnership $proc $parent $pythonPath)) {
            throw "Another application is using port 17860 or 17861 (PID $pidItem). No process was stopped."
        }
        $owned += $pidItem
    }
    foreach ($pidItem in $owned) {
        Write-Host "Recovering stopped Danmaku Guard helper (PID $pidItem). Cached results are preserved."
        Stop-Process -Id $pidItem -ErrorAction Stop
    }
    for ($i = 0; $i -lt 50; $i++) {
        if (@(Get-GuardListeners).Count -eq 0) { return }
        Start-Sleep -Milliseconds 100
    }
    throw 'Ports 17860/17861 have not been released yet. Please retry shortly.'
}
