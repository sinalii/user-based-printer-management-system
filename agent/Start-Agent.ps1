param(
    [Parameter(Mandatory)][string]$ConfigPath,
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$configFile = (Resolve-Path -LiteralPath $ConfigPath).Path
if ($Once) {
    & (Join-Path $PSScriptRoot 'PrintAgent.exe') $configFile --once
    if ($LASTEXITCODE -ne 0) { throw "PrintAgent.exe exited with code $LASTEXITCODE." }
    return
}

$config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
if ($config.agentId -notmatch '^[a-zA-Z0-9_-]{1,64}$') { throw 'Invalid agent ID.' }
Start-Service -Name "PmsPrintAgent-$($config.agentId)"
