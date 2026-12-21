#Requires -RunAsAdministrator
param(
    [ValidatePattern('^[a-zA-Z0-9_-]{1,64}$')]
    [string]$AgentId = 'test-agent-01',
    [string]$ServiceAccount = [Security.Principal.WindowsIdentity]::GetCurrent().Name
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.NTAccount]::new($ServiceAccount)
$sid = $identity.Translate([Security.Principal.SecurityIdentifier])
$account = $sid.Translate([Security.Principal.NTAccount]).Value
$localData = $env:LOCALAPPDATA
if ($sid.Value -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    $profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($sid.Value)"
    $localData = Join-Path (Get-ItemProperty -LiteralPath $profileKey).ProfileImagePath 'AppData\Local'
}
$state = Join-Path $localData "PrinterManagement\LocalTest\$AgentId"
$config = Join-Path $state 'agent.json'
$service = "PmsPrintAgent-$AgentId"
if (Get-Service -Name $service -ErrorAction SilentlyContinue) {
    throw "Service $service already exists. Check Get-Service $service."
}
if (!(Test-Path -LiteralPath $config) -or !(Test-Path -LiteralPath (Join-Path $state 'credential.dpapi'))) {
    throw "Missing configuration or credential in $state. Specify the original test user with -ServiceAccount."
}
$settings = Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
if ($settings.agentId -cne $AgentId -or $settings.server -ne 'http://127.0.0.1:3000') {
    throw 'Expected the local test configuration.'
}
try {
    $lock = [IO.File]::Open((Join-Path $state 'agent.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    $lock.Dispose()
} catch { throw 'Stop the console agent with Ctrl+C before installing the service.' }

$credential = Get-Credential -UserName $account -Message 'Enter your Windows account password for the local PrintPilot service.'
if (!$credential) { return }
if ($credential.UserName -ne $account) { throw "Use $account so the agent can decrypt the saved token." }

# Keep the test binary separate from the HTTPS deployment build.
$target = Join-Path $env:ProgramFiles "PrintPilot Local Test\$AgentId"
[void][IO.Directory]::CreateDirectory($target)
$exe = Join-Path $target 'PrintAgent.exe'
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /platform:x64 /define:LOCAL_TEST "/out:$exe" `
    /reference:System.ServiceProcess.dll /reference:System.Security.dll `
    /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll "$PSScriptRoot\PrintAgent\*.cs"
if ($LASTEXITCODE) { throw 'Local service build failed.' }
& "$PSScriptRoot\Installer\Install-Service.ps1" -ConfigPath $config -Credential $credential -LocalTest
