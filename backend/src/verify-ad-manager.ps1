$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.DirectoryServices.Protocols

$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$principal = [string]$inputData.principal
$guid = [guid]$inputData.guid
$server = $env:AD_SERVER
$baseDn = $env:AD_BASE_DN
if (-not $server -or -not $baseDn) { exit 2 }

$password = ConvertTo-SecureString ([string]$inputData.password) -AsPlainText -Force
$inputData.password = $null
$identifier = [System.DirectoryServices.Protocols.LdapDirectoryIdentifier]::new($server, 389, $true, $false)
$credential = [System.Net.NetworkCredential]::new($principal, $password)
$connection = [System.DirectoryServices.Protocols.LdapConnection]::new($identifier, $credential, 'Negotiate')
try {
    $connection.Timeout = [TimeSpan]::FromSeconds(8)
    $connection.SessionOptions.ProtocolVersion = 3
    $connection.SessionOptions.Signing = $true
    $connection.SessionOptions.Sealing = $true
    $connection.SessionOptions.ReferralChasing = 'None'
    $connection.Bind()

    $escapedGuid = ($guid.ToByteArray() | ForEach-Object { '\{0:x2}' -f $_ }) -join ''
    $filter = "(&(objectCategory=person)(objectClass=user)(objectGUID=$escapedGuid)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))"
    $request = [System.DirectoryServices.Protocols.SearchRequest]::new(
        $baseDn, $filter, 'Subtree', [string[]]@('userPrincipalName')
    )
    $response = $connection.SendRequest($request)
    if ($response.Entries.Count -ne 1) { exit 1 }
    $attribute = $response.Entries[0].Attributes['userPrincipalName']
    if ($null -eq $attribute -or $attribute.GetValues([string])[0] -ine $principal) { exit 1 }
    exit 0
} catch {
    $errorDetail = $_.Exception
    while ($errorDetail) {
        if ($errorDetail -is [System.DirectoryServices.Protocols.LdapException] -and $errorDetail.ErrorCode -eq 49) { exit 1 }
        $errorDetail = $errorDetail.InnerException
    }
    exit 2
} finally {
    $connection.Dispose()
    $password.Dispose()
}
