#Requires -RunAsAdministrator
# Run on a LAN pilot printer host after draining its print queues.
$ErrorActionPreference = 'Stop'
$binary = Join-Path $PSScriptRoot 'Service.exe'
$services = @(Get-Service -Name 'PmsPrintAgent-*' -ErrorAction SilentlyContinue)
if (!$services.Count) { throw 'No installed PrintPilot service found.' }
$channel = Get-WinEvent -ListLog 'Microsoft-Windows-PrintService/Operational'
if (!$channel.IsEnabled) {
    $channel.IsEnabled = $true
    $channel.SaveChanges()
}
foreach ($service in $services) {
    if ($service.Name -notmatch '^PmsPrintAgent-([A-Za-z0-9_-]{1,64})$') { continue }
    $file = Join-Path $env:ProgramFiles "PrintPilot Agent-$($Matches[1])\PrintAgent.exe"
    $image = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$($service.Name)").ImagePath
    if (!$image.StartsWith('"' + $file + '" ', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Unexpected installation path for $($service.Name)"
    }
    if ((Get-FileHash -LiteralPath $file).Hash -eq (Get-FileHash -LiteralPath $binary).Hash) { continue }
    $backup = "$file.$([Guid]::NewGuid()).bak"
    Copy-Item -LiteralPath $file -Destination $backup
    $running = $service.Status -eq 'Running'
    if ($running) { Stop-Service -InputObject $service }
    try {
        Copy-Item -LiteralPath $binary -Destination $file -Force
        if ($running) { Start-Service -InputObject $service }
    } catch {
        Copy-Item -LiteralPath $backup -Destination $file -Force
        if ($running) { Start-Service -InputObject $service }
        throw
    }
    Write-Output "Updated $file. Backup saved to $backup"
}
