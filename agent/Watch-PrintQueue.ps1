param(
    [Parameter(Mandatory)]
    [string]$PrinterName,
    [ValidateRange(1, 3600)]
    [int]$Seconds = 60
)

$ErrorActionPreference = 'Stop'
$observed = @{}
$deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
do {
    foreach ($job in Get-PrintJob -PrinterName $PrinterName) {
        $key = "$($job.ID):$($job.SubmittedTime)"
        $state = "$($job.TotalPages):$($job.JobStatus)"
        if ($observed[$key] -eq $state) { continue }
        $observed[$key] = $state
        [pscustomobject]@{
            jobId = $job.ID
            owner = $job.UserName
            totalPages = $job.TotalPages
            submitted = $job.SubmittedTime
            status = "$($job.JobStatus)"
        } | ConvertTo-Json -Compress
    }
    Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $deadline)
