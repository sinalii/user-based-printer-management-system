param(
    [ValidatePattern('^[a-zA-Z0-9_-]{1,64}$')]
    [string]$AgentId = 'test-agent-01',
    [switch]$BuildOnly
)
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA "PrinterManagement\LocalTest\$AgentId"
if ($BuildOnly) { $state = $env:TEMP }
$exe = Join-Path $state "PrintAgent.Local.$PID.exe"
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
[void][IO.Directory]::CreateDirectory($state)
try {
    & $compiler /nologo /warnaserror /platform:x64 /define:LOCAL_TEST "/out:$exe" `
        /reference:System.ServiceProcess.dll /reference:System.Security.dll `
        /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll "$PSScriptRoot\PrintAgent\*.cs"
    if ($LASTEXITCODE) { throw 'Local test build failed.' }
    if ($BuildOnly) { return }
    $config = Join-Path $state 'agent.json'
    @{ agentId = $AgentId; server = 'http://127.0.0.1:3000' } |
        ConvertTo-Json | Set-Content -LiteralPath $config -Encoding UTF8
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.Form
    try {
        $dialog.Text = "PrintPilot - $AgentId"
        $dialog.StartPosition = 'CenterScreen'
        $dialog.ClientSize = New-Object System.Drawing.Size(440,120)
        $label = New-Object System.Windows.Forms.Label
        $label.SetBounds(12,12,416,22)
        $label.Text = 'Paste the full agent token with Ctrl+V.'
        $field = New-Object System.Windows.Forms.TextBox
        $field.UseSystemPasswordChar = $true
        $field.SetBounds(12,38,416,24)
        $start = New-Object System.Windows.Forms.Button
        $start.SetBounds(308,76,120,32)
        $start.Text = 'Start agent'
        $start.DialogResult = 'OK'
        $start.Enabled = $false
        $field.Add_TextChanged({
            $start.Enabled = $field.Text.Trim() -cmatch '^[a-f0-9]{64}$'
            $label.Text = "Token length: $($field.Text.Trim().Length) / 64 lowercase hexadecimal characters"
        })
        $dialog.Controls.AddRange(@($label, $field, $start))
        $dialog.AcceptButton = $start
        $dialog.ActiveControl = $field
        if ($dialog.ShowDialog() -ne 'OK') { return }
        $token = ConvertTo-SecureString -String $field.Text.Trim() -AsPlainText -Force
    } finally { $dialog.Dispose() }
    try {
        if ($token.Length -ne 64) { throw 'Expected a 64-character agent token.' }
        $token | ConvertFrom-SecureString | Set-Content -LiteralPath (Join-Path $state 'credential.dpapi')
    } finally { $token.Dispose() }
    Write-Host "Check the dashboard for $AgentId. Press Ctrl+C to stop. Log: $state\agent.log"
    & $exe $config --console
    if ($LASTEXITCODE) { throw "Local agent exited with code $LASTEXITCODE." }
} finally {
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe }
}
