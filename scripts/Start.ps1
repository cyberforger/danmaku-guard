$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Launcher.ps1')
Set-Location -LiteralPath $script:ProjectRoot

if (-not (Get-GuardStatus) -and @(Get-GuardListeners).Count -gt 0) {
    Repair-GuardOrphan
}
if (Get-GuardStatus) {
    Start-Process 'http://127.0.0.1:17861'
    exit 0
}
$python = Join-Path $script:ProjectRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        throw 'uv is required for first-time setup. Install uv from https://docs.astral.sh/uv/ and run Start.cmd again.'
    }
    uv sync --python 3.12 --no-dev
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
& $python -m guard
