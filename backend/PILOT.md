# PrintPilot pilot

## Test Windows agents on the office LAN

Use a stable private IPv4 address on the server. From backend in Windows PowerShell,
run `.\New-LocalPilotCertificate.ps1 -LanAddress 192.168.47.173` once, substituting
the server's current address. From agent run `.\build-setup.cmd lan`.
Only distribute `dist\PrintPilot-Agent-Setup.exe` to approved test PCs.
The installer and service trust the embedded public certificate for that IP on
port 8444. Keep the private key in the server user's restricted
`%LOCALAPPDATA%\PrintPilot\LanHttps` folder.

Set `AGENT_LAN_IP=192.168.47.173` in backend/.env using the certificate IP and restart the backend. This starts the agent HTTPS listener with the dashboard. For standalone operation, omit that setting and run `npm.cmd run pilot:lan` separately.
The listener accepts the server's IPv4 subnet and serves agent endpoints and
`/health`. Keep the normal dashboard and local HTTPS listener separate.
Use an approved firewall rule scoped to Node, TCP 8444, the server address,
the office subnet and the domain profile. Test from a second PC using
`Test-NetConnection 192.168.47.173 -Port 8444`. Run **Install agent** and compare the installation ID with **Printers ? Pending approvals**. Approve the required local queues. The dashboard serves `PrintPilot-Agent-Setup.exe`. Build it with `build-setup.cmd lan` for this pilot. Rebuild the installer after changing the LAN certificate.


Remove AGENT_LAN_IP and restart the backend or stop the standalone pilot when testing ends and remove its firewall rule if installed.
The certificate lasts 30 days. If the address changes or the certificate expires,
stop the listener, securely archive the old LanHttps directory, generate a new
certificate, rebuild and reinstall the LAN pilot agents after draining their
outboxes. Review the IP restrictions again. Use the standard installer with a
trusted server certificate for deployment.

## Local HTTPS test on one Windows PC

Keep the normal dashboard running. In a separate terminal in `backend`, run
`npm.cmd run pilot:https` after each restart. This serves the agent routes and
`/health` at `https://127.0.0.1:8443` using the same database. No firewall
exception is needed. It does not change how port 3000 is exposed.

On initial setup only, run `.\New-LocalPilotCertificate.ps1` before starting
the listener. Keep the private PFX in the current user's restricted
`%LOCALAPPDATA%\PrintPilot\PilotHttps` folder. Never distribute it.
From `agent`, run `.\build-local-check.cmd https` and `.\build-setup.cmd pilot`.
The local HTTPS builds embed the public certificate and trust only that exact
certificate at the loopback address. Windows-wide trust is unchanged.

Use `dist\PrintPilot-HTTPS-Check.exe` with an existing agent. For a fresh installation with admin approval use `dist\PrintPilot-Local-HTTPS-Setup.exe`.
Do not use either build on a department PC. The 30-day certificate expires
even if a service is still running. For renewal, stop the pilot listener,
archive the old certificate folder securely, create a new certificate and
rebuild both local tools. Drain any pending jobs before uninstalling and
reinstalling a pilot service with the new build.

Run these commands in Windows PowerShell from `C:\projects\PrinterMangement\backend`.

1. Apply the database migrations with `npx.cmd prisma migrate deploy`.
2. Create an application department for each AD department you want to map. For example, run `npm.cmd run provision -- department "Finance"`. Sync matches department names case-insensitively after trimming spaces. Ambiguous or missing matches stay unresolved.
3. Set up the [AD sync Windows service](ad-sync/README.md) and confirm its first successful import.
4. Create the system administrator account with the PowerShell commands below.
5. Run `npm.cmd run dev` and open `http://localhost:3000/dashboard/`. Sign in with the administrator username and password to set a department's monthly page allowance. Quota months use Sri Lanka time.
6. Register a pilot queue with `npm.cmd run provision -- queue pilot-queue "Shared Printer Name"`. Register its agent with `npm.cmd run provision -- agent pilot-agent PRINT-PC pilot-queue` and save the returned agent token. Replace PRINT-PC with the host name. Keep all tokens private and use HTTPS for access outside the local machine.

In **Printers**, assign each queue to its owning department. If a verified employee has no department in AD, PrintPilot uses that printer department for quota and history. An employee whose AD department is populated but unmapped still needs a department mapping.

## Dashboard accounts

The system has one administrator account with access across all departments. Create it once from the backend directory:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Setup-Admin.ps1
```

Confirm that AD sync has populated the workstation roster with work emails. Serve the portal over HTTPS for employee registration.

Employees open **Set up employee access**, request a code at their roster email, and enter it with their chosen portal password. The code expires after 10 minutes. Future sign-ins use that password. Managers request a department and await administrator approval. Executives are created by an administrator, who can also create manager accounts. Those accounts use a temporary password that must be changed on first sign-in.

For employee verification email, configure the following on the backend and restart it.

| Variable | Value |
|---|---|
| `PRINT_MAIL_TENANT_ID` | Microsoft Entra tenant ID |
| `PRINT_MAIL_CLIENT_ID` | ID of the application authorized to send mail |
| `PRINT_MAIL_CLIENT_SECRET` | Application client secret |
| `PRINT_MAIL_FROM` | Dedicated Microsoft 365 sender mailbox |
| `EMPLOYEE_OTP_SECRET` | Random server secret of at least 32 characters, separate from the mail credentials |

Authorize the app to send from the dedicated mailbox through Microsoft Graph. [Microsoft Graph sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0)

Managers can review their department's recorded queues, jobs, and quota history and request more pages for a configured month. Administrators can approve or reject requests under **Approvals**. Approval increases the allowance for that month. The portal displays empty states until corresponding records exist.

## Administrator console

In **Quota Management**, select daily, weekly or monthly and set the first start date and allocation. **Automatically renew each period** creates the next plan at the next day, Monday or first of the month. Each department and frequency renews independently from its latest plan. A null recurring allowance disables renewal. Approved extra pages apply only to the current plan. Use **Adjust** on the latest plan to change or stop renewal.

Dates include both endpoints in Sri Lanka time. Renewal runs on demand when the dashboard, quota export or print service needs the new period. A backdated plan does not charge earlier jobs retroactively. An authorization reserves capacity on every active plan. Available pages equal allocation minus confirmed usage minus outstanding reservations.

### Print decision retention

The API deletes PrintJob records on startup and hourly while running. Each record expires one calendar month after creation in Asia/Colombo time. The portal applies the same window to combined print history. Older decision details will be unavailable for exports. DepartmentQuota counters retain confirmed usage after cleanup. Expired Windows events are ignored. Each job keeps its latest observation. Late print confirmations can settle usage once without overwriting newer status.

### Confirming print usage

The API processes agent-reported Printed events and checks the local Windows PrintService Operational log every 30 seconds for event 307. The latter requires a Windows API host with log access, a local registered agent, and a configured Windows queue. The reader retries unmatched events for up to 24 hours. It requires a unique matching agent host, queue, job number, owner and preceding spool record. An output job on a separate printer, a missed observation or an ambiguous match needs reconciliation. Windows reports spooler completion and cannot prove that paper reached the output tray.

DepartmentQuota stores used and reserved page counts. A reservation applies to every active plan. Confirmation releases reserved pages and adds the actual printed count once. Cancellation or expiry of an unresolved decision releases its reservation. Deleting a confirmed decision preserves usage. Keep spool records for duplicate detection. Review unresolved reservations with this query.

```sql
SELECT j."queueId", j."jobId", q."departmentId", q."periodType", q."startDate", q."endDate", j.pages
FROM "PrintJob" j JOIN "DepartmentQuota" q ON q.id=ANY(j."quotaIds") WHERE j."printedPages" IS NULL
ORDER BY q."departmentId", q."startDate";
```

Use **Approvals** to review manager requests and **Users & Access** to manage roles, departments, and account status. Saving an access change signs that user out of active sessions. **Printers** can register a queue and display the agent token once. **Reports & Audit** exports usage, quota, and audit records to CSV. Renaming a department changes the name used to match employee departments on the next AD sync.

Enabled **Print Policies** apply page limits to new central print decisions before the quota is charged. A held or blocked decision does not use pages. For physical enforcement, follow the [agent holding-queue setup](../agent/README.md#enable-quota-enforcement-on-a-printer-host).

When serving behind an HTTPS reverse proxy, set `DASHBOARD_SECURE_COOKIE=true` to require HTTPS for dashboard session cookies.

## Check the Windows queue

On the Windows PC that hosts the shared queue, run:

```powershell
npm.cmd run print:observe -- -PrinterName 'Shared Printer Name' -Seconds 120
```

Send jobs from an employee workstation through that shared queue. Compare the owner, submitting workstation, and page count with the expected values. Include a one-page job, different document types, and a multiple-copy job. This diagnostic samples the queue and can miss short-lived jobs.

## Check the central decision

With a configured quota, send a synthetic job to the local API. Use a dedicated pilot department and queue because an allowed request reserves quota.

```powershell
$agentToken = Read-Host 'Agent token' -AsSecureString
$token = [System.Net.NetworkCredential]::new('', $agentToken).Password
$body = @{
    computerName = 'PRINT-PC'
    queueId = 'pilot-queue'
    sourceComputerName = 'EMPLOYEE-PC'
    jobId = [guid]::NewGuid().ToString()
    owner = 'employee-windows-username'
    pages = 1
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://localhost:3000/api/agents/pilot-agent/decision' `
    -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json' -Body $body
Remove-Variable token, agentToken
```

Use the registered host and assigned employee PC names. The response reports `allow`, `block`, or `hold`.

## Report exports

CSV downloads run directly in Node.js. For Excel and PDF downloads, run
`python -m pip install -r requirements-reports.txt` from the backend directory
using the API service account. Set `REPORT_PYTHON` to the Python executable
if it is outside the service PATH. Restart the API after environment changes.
The report routes accept `?format=csv`, `?format=xlsx` or `?format=pdf`.
Omitting the format keeps the original CSV download. The renderer receives
only the authorized result through standard input and returns the file in memory.
