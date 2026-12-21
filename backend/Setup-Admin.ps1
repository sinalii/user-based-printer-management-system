$ErrorActionPreference = 'Stop'
$adminUsername = (Read-Host 'Administrator username').Trim()
if (-not $adminUsername -or $adminUsername.Length -gt 128) {
    throw 'Enter an administrator username of 1 to 128 characters.'
}

$adminPassword = Read-Host 'Administrator password (8 to 64 characters)' -AsSecureString
$passwordBytes = $null
try {
    if ($adminPassword.Length -lt 8 -or $adminPassword.Length -gt 64) {
        throw 'The password must be 8 to 64 characters long.'
    }

    $passwordBytes = [Text.Encoding]::UTF8.GetBytes(
        [System.Net.NetworkCredential]::new('', $adminPassword).Password
    )
    Push-Location -LiteralPath $PSScriptRoot
    try {
        [Convert]::ToBase64String($passwordBytes) | node.exe src/provision.js admin $adminUsername
        if ($LASTEXITCODE -ne 0) {
            throw 'Administrator setup failed. See the error above.'
        }
    } finally {
        Pop-Location
    }
} finally {
    if ($passwordBytes) { [Array]::Clear($passwordBytes, 0, $passwordBytes.Length) }
    $adminPassword.Dispose()
}
