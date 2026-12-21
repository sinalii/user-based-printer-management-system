#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][string]$ConfigPath,
    [Parameter(Mandatory)][pscredential]$Credential,
    [switch]$LocalTest
)

$ErrorActionPreference = 'Stop'
$configFile = (Resolve-Path -LiteralPath $ConfigPath).Path
$config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
if ($config.agentId -notmatch '^[a-zA-Z0-9_-]{1,64}$') { throw 'Invalid agent ID.' }
if (!(Test-Path -LiteralPath (Join-Path (Split-Path -Parent $configFile) 'credential.dpapi') -PathType Leaf)) {
    throw 'Run Initialize-Agent.ps1 under the service account first.'
}

$executable = Join-Path (Split-Path -Parent $PSScriptRoot) 'PrintAgent.exe'
if ($LocalTest) {
    $executable = Join-Path $env:ProgramFiles "PrintPilot Local Test\$($config.agentId)\PrintAgent.exe"
}
if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Build PrintAgent.exe with build.cmd first.' }

$name = "PmsPrintAgent-$($config.agentId)"
$legacyName = "PrinterManagement-$($config.agentId)"
$task = Get-ScheduledTask -ErrorAction Stop | Where-Object TaskName -eq $legacyName
if ($task | Where-Object State -ne 'Disabled') {
    throw "Stop and disable the existing scheduled task $legacyName before installing the service."
}
if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
    throw "Service $name already exists. Manage it through Windows Services."
}

$binaryPath = '"{0}" "{1}"' -f $executable, $configFile
New-Service -Name $name -DisplayName "PrintPilot Agent ($($config.agentId))" `
    -Description 'Reports local Windows print queue observations to PrintPilot.' `
    -BinaryPathName $binaryPath -Credential $Credential -StartupType Automatic -DependsOn Spooler | Out-Null

& "$env:windir\System32\sc.exe" failure $name 'reset=' 86400 'actions=' 'restart/60000/restart/60000/restart/60000'
if ($LASTEXITCODE -ne 0) { throw "Service $name was created, but configuring recovery failed (sc.exe exit $LASTEXITCODE)." }
Start-Service -Name $name
Get-Service -Name $name
