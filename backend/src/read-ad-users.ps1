param(
    [string]$Server = 'ad.guston.lk',
    [string]$BaseDn = 'DC=guston,DC=lk',
    [string]$UserPrincipalName = 'printer.user@guston.lk',
    [switch]$Check,
    [switch]$ExportSnapshot,
    [switch]$IntegratedAuthentication,
    [switch]$DepartmentReport,
    [switch]$ComputerAssignmentReport,
    [ValidatePattern('^[A-Za-z][A-Za-z0-9-]*$')]
    [string]$AssignedPcAttribute,
    [string]$DepartmentOuMap,
    [string]$CredentialPath
)

$ErrorActionPreference = 'Stop'
if (($DepartmentReport -or $ComputerAssignmentReport) -and ($ExportSnapshot -or $Check -or ($DepartmentReport -and $ComputerAssignmentReport))) {
    throw 'Run one LDAP report at a time, separately from sync or bind checks.'
}
$ouDepartments = @{}
if ($DepartmentOuMap) {
    $mappings = Get-Content -LiteralPath $DepartmentOuMap -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($mappings -isnot [pscustomobject]) {
        throw 'The department OU map must be a JSON object keyed by full OU distinguished name.'
    }
    foreach ($mapping in $mappings.PSObject.Properties) {
        if ($mapping.Name -notlike "OU=*,$BaseDn" -or $mapping.Value -isnot [string] -or
            [string]::IsNullOrWhiteSpace($mapping.Value)) {
            throw 'Each department mapping requires a full OU distinguished name and a department name.'
        }
        $ouDepartments[$mapping.Name] = $mapping.Value.Trim()
    }
}
if (($ExportSnapshot) -and ($Server -ne 'ad.guston.lk' -or $BaseDn -ne 'DC=guston,DC=lk')) {
    throw 'Sync requires the full configured guston.lk directory.'
}
Add-Type -AssemblyName System.DirectoryServices.Protocols

$password = $null
if ($IntegratedAuthentication) {
    if ($CredentialPath) { throw 'Integrated authentication uses the Windows process identity.' }
    $credential = [System.Net.CredentialCache]::DefaultNetworkCredentials
} elseif ($CredentialPath) {
    $savedCredential = Import-Clixml -LiteralPath $CredentialPath
    if ($savedCredential -isnot [pscredential]) { throw 'Invalid saved AD credential.' }
    $UserPrincipalName = $savedCredential.UserName
    $password = $savedCredential.Password
} else {
    $password = Read-Host "AD password for $UserPrincipalName" -AsSecureString
}
if (!$IntegratedAuthentication) {
    if ($null -eq $password -or $password.Length -eq 0) { throw 'An Active Directory password is required.' }
    $credential = [System.Net.NetworkCredential]::new($UserPrincipalName, $password)
}

$identifier = [System.DirectoryServices.Protocols.LdapDirectoryIdentifier]::new($Server, 389, $true, $false)
$connection = [System.DirectoryServices.Protocols.LdapConnection]::new($identifier, $credential, 'Negotiate')

try {
    $connection.Timeout = [TimeSpan]::FromSeconds(15)
    $connection.SessionOptions.ProtocolVersion = 3
    $connection.SessionOptions.Signing = $true
    $connection.SessionOptions.Sealing = $true
    $connection.SessionOptions.ReferralChasing = 'None'
    $connection.Bind()

    if ($Check) {
        $request = [System.DirectoryServices.Protocols.SearchRequest]::new(
            $BaseDn, '(objectClass=*)', 'Base', [string[]]@('distinguishedName')
        )
        $response = $connection.SendRequest($request)
        if ($response.Entries.Count -ne 1) {
            throw 'The configured Active Directory search base was not found.'
        }
        Write-Output 'Active Directory bind and base read succeeded.'
        return
    }

    $departmentReportRows = [System.Collections.Generic.List[object]]::new()
    function Read-DirectoryEntries([string]$Filter, [string[]]$Attributes, [switch]$ResolveDepartment) {
        $request = [System.DirectoryServices.Protocols.SearchRequest]::new(
            $BaseDn, $Filter, 'Subtree',
            [string[]]($Attributes + 'objectGUID')
        )
        $page = [System.DirectoryServices.Protocols.PageResultRequestControl]::new(500)
        [void]$request.Controls.Add($page)

        do {
            $response = $connection.SendRequest($request)
            foreach ($entry in $response.Entries) {
                $user = [ordered]@{}
                foreach ($attribute in $attributes) {
                    $value = $entry.Attributes[$attribute]
                    if ($null -ne $value -and $value.Count -gt 0) {
                        $user[$attribute] = $value.GetValues([string])[0]
                    } else {
                        $user[$attribute] = $null
                    }
                }
                if ($ResolveDepartment -and [string]::IsNullOrWhiteSpace($user['department']) -and ($DepartmentReport -or $ouDepartments.Count)) {
                    # Split the DN into RDNs without splitting escaped commas.
                    $rdns = @([regex]::Matches($entry.DistinguishedName, '(?:\\.|[^\\,])+') | ForEach-Object Value)
                    $parentPath = $rdns[1..($rdns.Count - 1)] -join ','
                    if ($DepartmentReport) {
                        $departmentReportRows.Add([pscustomobject]@{ ParentPath = $parentPath })
                    }
                    for ($i = 1; $i -lt $rdns.Count; $i++) {
                        if ($rdns[$i] -notlike 'OU=*') { continue }
                        $ouPath = $rdns[$i..($rdns.Count - 1)] -join ','
                        if ($ouDepartments.ContainsKey($ouPath)) {
                            $user['department'] = $ouDepartments[$ouPath]
                            break
                        }
                    }
                }
                if ($ResolveDepartment -and $entry.DistinguishedName -match '(?:^|,)OU=(Avissawella|Thalawa|Thambuththegama|Imbulana|Ulapane)(?:,|$)') {
                    $user['site'] = $Matches[1]
                }
                $user['objectGuid'] = [guid]::new([byte[]]$entry.Attributes['objectGUID'][0]).ToString()
                [pscustomobject]$user
            }

            $pageResult = $response.Controls | Where-Object {
                $_ -is [System.DirectoryServices.Protocols.PageResultResponseControl]
            } | Select-Object -First 1
            if ($null -eq $pageResult) {
                throw 'Active Directory did not return the paging control.'
            }
            $page.Cookie = $pageResult.Cookie
        } while ($page.Cookie.Length -gt 0)
    }

    $computerFilter = '(&(objectCategory=computer)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))'
    $userFilter = '(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))'
    if ($ComputerAssignmentReport) {
        $candidateAttributes = @('description', 'info') + @(1..15 | ForEach-Object { "extensionAttribute$_" })
        if ($AssignedPcAttribute) {
            $candidateAttributes += $AssignedPcAttribute
        }
        $reports = @(
            @{ Kind = 'computers'; Filter = $computerFilter; Standard = 'managedBy' }
            @{ Kind = 'users'; Filter = $userFilter; Standard = 'userWorkstations' }
        )
        foreach ($report in $reports) {
            $attributes = @((@($report.Standard) + $candidateAttributes) | Select-Object -Unique)
            $accounts = @(Read-DirectoryEntries $report.Filter $attributes)
            Write-Output "Enabled AD $($report.Kind): $($accounts.Count)"
            foreach ($attribute in $attributes) {
                $populated = @($accounts | Where-Object {
                    -not [string]::IsNullOrWhiteSpace($_.PSObject.Properties[$attribute].Value)
                }).Count
                if ($populated -gt 0 -or $attribute -in @($report.Standard, $AssignedPcAttribute)) {
                    Write-Output "  ${attribute}: $populated"
                }
            }
        }
        return
    }

    $users = @(Read-DirectoryEntries $userFilter @('sAMAccountName', 'displayName', 'mail', 'department', 'userPrincipalName') -ResolveDepartment)
    if ($DepartmentReport) {
        Write-Output "Active accounts: $($users.Count). Missing AD department: $($departmentReportRows.Count)."
        $departmentReportRows | Group-Object ParentPath | Sort-Object Count -Descending |
            Format-Table @{Label = 'Accounts'; Expression = { $_.Count }},
                @{Label = 'AD parent path'; Expression = { $_.Name }} -AutoSize -Wrap
        return
    }

    if ($ExportSnapshot) {
        $computers = @(Read-DirectoryEntries $computerFilter @('sAMAccountName', 'department') -ResolveDepartment)
        $json = ConvertTo-Json -InputObject @{ employees = $users; computers = $computers } -Depth 4 -Compress
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        [Console]::WriteLine($json)
    } else {
        ConvertTo-Json -InputObject $users -Depth 3
    }
}
finally {
    $connection.Dispose()
    if ($null -ne $password) { $password.Dispose() }
}
