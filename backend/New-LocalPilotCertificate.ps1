using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

param([string]$LanAddress)

$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'PrintPilot\PilotHttps'
if ($LanAddress) {
    $ip = [Net.IPAddress]::Parse($LanAddress)
    $addresses = foreach ($adapter in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        foreach ($entry in $adapter.GetIPProperties().UnicastAddresses) { $entry.Address.IPAddressToString }
    }
    if ($ip.IPAddressToString -ne $LanAddress -or $LanAddress -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -or
        $LanAddress -notin $addresses) {
        throw 'Use a private IPv4 address assigned to this computer.'
    }
    $dir = Join-Path $env:LOCALAPPDATA 'PrintPilot\LanHttps'
}
if (!(Test-Path -LiteralPath $dir)) {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    [void][IO.Directory]::CreateDirectory($dir,$acl)
}
$keyFile = Join-Path $dir 'localhost.pfx'
$certFile = Join-Path $dir 'localhost.cer'
if (Test-Path -LiteralPath $keyFile) { throw 'Pilot key already exists. Reuse the existing certificate.' }
$rsa = [RSACng]::new(2048)
try {
    $name = if ($LanAddress) { $LanAddress } else { 'localhost' }
    $request = [CertificateRequest]::new("CN=$name",$rsa,[HashAlgorithmName]::SHA256,[RSASignaturePadding]::Pkcs1)
    $names = [SubjectAlternativeNameBuilder]::new()
    if ($LanAddress) { $names.AddIpAddress($ip) }
    else {
        $names.AddIpAddress([Net.IPAddress]::Loopback)
        $names.AddDnsName('localhost')
    }
    $request.CertificateExtensions.Add($names.Build())
    $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false,$false,0,$true))
    $uses = [OidCollection]::new()
    [void]$uses.Add([Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($uses,$false))
    $cert = $request.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-5),[DateTimeOffset]::Now.AddDays(30))
    [IO.File]::WriteAllBytes($certFile,$cert.Export([X509ContentType]::Cert))
    [IO.File]::WriteAllBytes($keyFile,$cert.Export([X509ContentType]::Pfx,''))
    $cert | Select-Object Subject,NotAfter
} finally { $rsa.Dispose() }
