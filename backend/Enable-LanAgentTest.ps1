#Requires -RunAsAdministrator
# Temporary access for this laptop's domain network. Run with -Undo after testing.
param([switch]$Undo)
$ErrorActionPreference = 'Stop'
$name = 'PrintPilot-LAN-Test-8444'
$program = 'C:\Program Files\nodejs\node.exe'
$ip = '192.168.47.173'
$blockName = 'TCP Query User{19AE7378-19C7-4CE9-A948-F9E67CC92128}C:\program files\nodejs\node.exe'
$block = Get-NetFirewallRule -Name $blockName -PolicyStore PersistentStore
if ($block.Action -ne 'Block' -or $block.Direction -ne 'Inbound' -or
    $block.Profile -ne 'Domain' -or ($block | Get-NetFirewallApplicationFilter).Program -ne $program) {
    throw 'The local Node firewall rule changed. Review it before proceeding.'
}
$filter = $block | Get-NetFirewallPortFilter
if ($Undo) {
    $filter | Set-NetFirewallPortFilter -LocalPort Any
    Remove-NetFirewallRule -Name $name
    return
}
if ($filter.Protocol -ne 'TCP' -or $filter.LocalPort -ne 'Any') {
    throw 'Expected a TCP block on all ports. Check whether the exception is already active.'
}
$network = Get-NetIPAddress -IPAddress $ip -AddressFamily IPv4
if ($network.PrefixLength -ne 23 -or
    (Get-NetConnectionProfile -InterfaceIndex $network.InterfaceIndex).NetworkCategory -ne 'DomainAuthenticated') {
    throw 'Connect to the expected office domain network first.'
}
New-NetFirewallRule -Name $name -DisplayName 'PrintPilot agent HTTPS test' -Direction Inbound -Action Allow `
    -Profile Domain -Program $program -Protocol TCP -LocalAddress $ip -LocalPort 8444 -RemoteAddress '192.168.46.0/23'
try {
    $filter | Set-NetFirewallPortFilter -LocalPort '1-8443','8445-65535'
} catch {
    Remove-NetFirewallRule -Name $name
    throw
}
