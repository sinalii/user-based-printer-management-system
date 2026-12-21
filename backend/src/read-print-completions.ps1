param([int]$Seconds = 120)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$filter = @{
    LogName = 'Microsoft-Windows-PrintService/Operational'
    Id = 307
    StartTime = (Get-Date).AddSeconds(-$Seconds)
}
try {
    Get-WinEvent -FilterHashtable $filter | ForEach-Object {
        $fields = $_.Properties
        if ($fields.Count -ge 8) {
            # Omit document titles, ports and client addresses.
            [pscustomobject]@{
                record = $_.RecordId
                time = $_.TimeCreated.ToUniversalTime().ToString('o')
                job = [string]$fields[0].Value
                owner = [string]$fields[2].Value
                printer = [string]$fields[4].Value
                pages = [string]$fields[7].Value
            } | ConvertTo-Json -Compress
        }
    }
} catch {
    if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw }
}
