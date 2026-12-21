#Requires -RunAsAdministrator
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('\A[a-zA-Z0-9_-]{1,64}\z')]
    [string]$AgentId
)

$ErrorActionPreference = 'Stop'
$name = "PmsPrintAgent-$AgentId"
$service = Get-Service -Name $name -ErrorAction SilentlyContinue
if ($null -eq $service) {
    Write-Output "Service $name is already absent."
    return
}

try {
    if (!$PSCmdlet.ShouldProcess($name, 'Stop and remove Windows service')) { return }

    if ($service.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
        Stop-Service -InputObject $service -Confirm:$false
        $service.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(30))
    }

    & "$env:windir\System32\sc.exe" delete $name
    if ($LASTEXITCODE -ne 0) { throw "Could not remove service $name (sc.exe exit $LASTEXITCODE)." }
} finally {
    $service.Dispose()
}
