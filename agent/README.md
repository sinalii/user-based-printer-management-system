# Windows print agent service

## Install with the Windows wizard

Run `build-setup.cmd` in this directory on a 64-bit Windows build PC with .NET Framework 4.8. With `AGENT_LAN_IP` configured, the default build embeds the LAN certificate and server address. Use `build-setup.cmd lan` to explicitly select this mode or `build-setup.cmd standard` for a user-entered HTTPS address. Both produce the same installer filename. Copy **only** `dist\PrintPilot-Agent-Setup.exe` to the computer that hosts the print queue. The other files in dist are build and test artifacts. The local build is unsigned. Follow your organization's software approval and signing process before distribution.

1. Make the PrintPilot API available at an HTTPS address reachable from the printer PC. The certificate must be trusted by the computer and match the server name. The HTTP localhost test is separate.
2. Install printers machine-wide so the Windows service can see them. Install the agent once on each PC with a local queue. For a Windows share, install it on the spooler host only. For direct USB or TCP/IP queues on different PCs, approve each PC separately. The dashboard tracks each queue independently, even when the physical printer is the same.
3. Run the installer as administrator. Enter the server's HTTPS base URL without the dashboard path and choose **Install agent**. The LAN pilot installer has a preconfigured address. Setup generates an installation ID and a machine-protected secret. No AD computer record or employee password is required.
4. Compare the installation ID shown by setup with **Printers ? Pending approvals** in the admin dashboard. Check the PC name, driver and port. Choose the site, department and display name. Optionally approve other listed queues on that installation for the same department. The service refreshes its inventory every 30 seconds. Rejected queues stay inactive until restored and approved. A PC with no eligible queues can check in, and any printer added later needs its own approval.
5. Check the healthy status and print a test page. Use **Printers & Analytics ? Observed Queue Jobs** to verify monitoring. The discovery wizard configures monitoring only. Existing manually configured holding queues continue to support enforcement as described below. Avoid approving their private output queues separately.

The automatic service is named `PmsPrintAgent-Discovery`. Its restricted state folder is `%ProgramFiles%\PrintPilot Agent-Discovery\State`. The root log records discovery failures. Each queue has its own log and event outbox. If setup cannot confirm enrollment, check the service, HTTPS trust and machine printer permissions. The service retries automatically.

To retire an installation, drain its outboxes, revoke access to its queues, then uninstall through Windows Settings ? Apps. Uninstall deletes local data including unsent events. For a reinstall on the same PC, verify the new installation ID and explicitly replace the old binding to retain queue history. Retire legacy services before replacing them. Use distinct Windows hostnames across PCs.

Run `test-setup.cmd` to rebuild and exercise configuration, packaging, credential storage and simulated API responses. It does not install a service.

The C# agent runs as a Windows service on the PC hosting the queue. It calls the Windows Print Spooler directly and samples jobs at the configured interval (500 ms by default), plus processing time. It reports the owner, document name, job ID, queue ID, page count when known, status, and submission time. A job that the agent no longer observes is reported as absent, since Windows queue visibility alone cannot distinguish printing, cancellation, or deletion.

The agent writes pending events to a local outbox before sending them over HTTPS. Temporary delivery failures retry with backoff, and the central API deduplicates event retries. Invalid events move to the local `rejected` folder. Status updates and heartbeats are independent. The admin dashboard marks an agent offline after 90 seconds without a heartbeat.

## Set up one host

1. From `backend` on the central server, apply the migrations and register the queue and agent. Use the host's Windows computer name as returned by `$env:COMPUTERNAME`.

   ```powershell
   npx.cmd prisma migrate deploy
   npm.cmd run provision -- queue finance-printer "Finance Printer"
   npm.cmd run provision -- agent finance-host FINANCE-PC finance-printer
   ```

   The last command prints the agent token. The queue command prints a separate credential for the quota decision API.

2. On 64-bit Windows with .NET Framework 4.8 or later, run `.\build.cmd` in the `agent` folder. Deploy the folder, including `PrintAgent.exe`, to a stable location where only administrators can modify the program files, such as a directory under Program Files. Serve PrintPilot over HTTPS with a certificate trusted by the Windows host.

3. Run setup in Windows PowerShell under the intended service account. Enter the PrintPilot token at the prompt. For an existing deployment, reuse its `agent.json` path and skip initialization.

   ```powershell
   $config = .\Initialize-Agent.ps1 -AgentId finance-host -QueueId finance-printer `
       -PrinterName 'Finance Printer' -Server 'https://printpilot.example.org'
   .\PrintAgent.exe "$config" --once
   ```

   The token is protected by Windows DPAPI for this user on this computer. The config, outbox, rejected events, and local log are stored under `%LOCALAPPDATA%\PrinterManagement\finance-host`.

4. From an elevated Windows PowerShell session, set `$config` to the full path printed by initialization. If migrating a scheduled-task deployment, stop and disable the old task in Task Scheduler first. Install the service using the same Windows account that initialized the credential. This account needs **Log on as a service**, permission to query the local queue, and read/write access to the state directory. Use the queue's local printer name as shown on its host.

   ```powershell
   $credential = Get-Credential -Message 'Windows account that initialized the print agent'
   .\Installer\Install-Service.ps1 -ConfigPath $config -Credential $credential
   ```

   The service starts immediately and at boot. Use `Get-Service PmsPrintAgent-finance-host` to check its state and review `agent.log` for queue and delivery errors. For local troubleshooting with the service stopped, run `.\PrintAgent.exe "$config" --console` under the service account and press Ctrl+C to stop. `Watch-PrintQueue.ps1` is a standalone, time-limited queue diagnostic.

5. Submit a test document through the shared queue from a different Windows workstation. Check the administrator's **Windows agents** panel for a healthy heartbeat and the **Observed queue jobs** panel for the captured job. The watcher samples the queue, so short-lived jobs may be missed. Test with a paused test queue to inspect fields safely.

## Manage queue settings centrally

In PrintPilot, open the assigned printer's **Edit details** dialog. Enter the queue name as it appears on the Windows host and set **Agent polling (ms)** to a value from 500 to 30000. Agents assigned to that printer fetch the settings at startup and at each 30-second check-in. For a new agent that will use central settings only, omit both the local queue ID and printer name when running initialization.

The service verifies that it can read the configured queue and checks the holding and output pair when enforcement is enabled. It keeps its last valid settings on failed downloads or invalid changes, including across restarts. In **Registered Windows Agents**, refresh the dashboard to see the applied version or the pending version and the last version the agent reported. The agent log records failed configuration checks.

Clear the polling interval to return agents to their local settings on the next successful check-in. An agent with no local fallback then stops observing until central settings are configured again. If changing an enforcement queue, finish processing jobs in the old holding queue before switching to avoid leaving jobs there. The local output queue and spool directory remain host settings.

## Enable quota enforcement on a printer host

The service observes an ordinary queue when `outputPrinterName` is empty. For enforcement, create two local queues per physical printer. Employees print through the shared holding queue. The separate output queue connects to the physical printer.

1. Keep the physical printer on a local **unshared** output queue. Give the service account permission to print to it. Remove employee access to that queue and direct routes to the physical printer if those routes would bypass department quota enforcement.
2. Create a local holding queue using the same driver and device settings. Use a **Local Port** named `NUL:` for this queue, enable spooling, and select **Pause Printing** before sharing it. Keep it paused. Its port cannot send jobs to the physical printer. Disable advanced printing features or configure the driver for RAW spooling where supported. Expose only the holding queue to employees.
3. Give the service account **Manage Printers** and **Manage Documents** rights on the holding queue, read permission on its spool directory and spool files, and the usual service and state-directory rights. Use the actual spool directory if Windows or the queue overrides the default. Use one registered agent and PrintPilot queue ID per holding/output pair.
4. Deploy the updated backend and agent API first. Set the registered Windows queue in the dashboard to the **holding** queue. For manual setup, initialize the printer host as the service account. Use the holding queue's local name for `-PrinterName`.

   ```powershell
   $config = .\Initialize-Agent.ps1 -AgentId finance-host -QueueId finance-printer `
       -PrinterName 'Finance Holding' -OutputPrinterName 'Finance Output' `
       -Server 'https://printpilot.example.org'
   ```

   For an existing service, drain pending jobs and stop the service before changing the dashboard assignment. Preserve its registration, token, and state. Back up the executable and configuration. In the existing `State\agent.json`, set `printerName` to the holding queue, `outputPrinterName` to the private printer, and `spoolDirectory` to the absolute spool path (normally `C:\\Windows\\System32\\spool\\PRINTERS` in JSON). Replace the installed `PrintAgent.exe` with the matching service build from `dist` (`PilotService.exe` for local HTTPS, `LanService.exe` for LAN HTTPS, or `Service.exe` for production). Keep the installed filename. Restart the service and verify that it has applied the holding queue configuration.

   Verify that the service account can read spool files and delete held jobs. A healthy heartbeat alone does not verify those permissions. With 5 pages available, submit a 10-page test to the holding queue. Check that the output queue receives nothing, the dashboard shows **Blocked (quota exceeded)** with zero printed pages, and the balance stays at 5. A 5-page job should then be eligible for approval if all other checks pass.
5. Pilot with a workstation listed in `EmployeePcAssignment`, its assigned domain user, and a configured current-month department quota. Test allowed and over-quota jobs, a mismatched workstation, several simultaneous submissions, several document types and copy counts, an offline PrintPilot, and a spooler or service restart. Confirm physical output, the submitting PC and owner from the spooler, quota usage, and the PrintPilot decision history.

The holding agent processes completed RAW spool files with Windows-reported page counts. An approved job is submitted to the output queue and the original held job is removed. A blocked job is removed without forwarding. Jobs with no reliable page count or workstation assignment stay held, as do unsupported spool formats and jobs awaiting PrintPilot. Some drivers report no page count for RAW jobs, so the driver and workstation pilot is required before rollout. An approval records reserved quota and output submission does not confirm physical delivery.

If output submission is interrupted, the agent leaves the job held and retains a `.started` marker in its local `dispatch` directory. Check the physical output and output queue before resolving that job manually. If output was accepted, remove the original held job. If you confirm it was never accepted, remove the marker to retry with the original PrintPilot decision. Employee pop-up notifications are optional and are not configured by this service.

## Uninstall

Run this from elevated Windows PowerShell.

```powershell
.\Installer\Uninstall-Service.ps1 -AgentId finance-host
```

The uninstaller stops the service and removes its registration. Configuration, credentials, logs, and pending events stay in the agent state directory for reuse.
