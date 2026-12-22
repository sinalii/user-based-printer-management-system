# AD sync Windows service

The Windows API starts the worker automatically. Set AD_SYNC_EMBEDDED=false in backend/.env when using the standalone service below. Build the reader with ad-sync\build.cmd before starting either mode. Imports add employees with unique email addresses and missing PC assignments. Existing records are preserved. It imports enabled employees and computers from the full Guston directory, uses the existing department OU map, and records results in PostgreSQL.

- The scheduled sync runs daily at **10:00 AM Sri Lanka time** (`Asia/Colombo`).
- To run an additional sync on each service start, set `AD_SYNC_ON_STARTUP=true` in `backend/.env` and restart the service. The default is `false`.
- The worker logs failures and retries scheduled and startup syncs up to twice, waiting five minutes between attempts. Retries yield to the next daily run.

The LDAP reader uses the Windows process identity with Negotiate, signing, and sealing. Run the service under the same group Managed Service Account (gMSA) that ran the scheduled sync. The server must already be allowed to use that account.

## Install from an elevated Command Prompt

From `backend`, install the Node.js dependencies and apply the database migrations. Set `DATABASE_URL` in `backend/.env` and grant the gMSA read access to the application and configuration and write access to the service log directory.

1. Run `ad-sync\build.cmd` to compile the LDAP reader with Windows .NET Framework 4.x.
2. Place a [WinSW executable](https://github.com/winsw/winsw/releases) supporting gMSA in `ad-sync` as `PrinterManagement-ADSync.exe`.
3. Copy `ad-sync\PrinterManagement-ADSync.xml.example` to `ad-sync\PrinterManagement-ADSync.xml`. Set the username to the existing gMSA, including its trailing dollar sign. Adjust the absolute Node.js path if needed.
4. Run `ad-sync\PrinterManagement-ADSync.exe install`.
5. On an existing installation, wait for any active legacy sync to finish and disable its scheduled launch before starting the service. Run `ad-sync\PrinterManagement-ADSync.exe start`.
6. Check `ad-sync\logs` and confirm a successful entry in `DirectorySyncRun` after the first scheduled run. To verify the gMSA immediately on a first deployment, temporarily enable `AD_SYNC_ON_STARTUP` before starting the service. Windows starts the service automatically on reboot and restarts it after a process failure.

## Run a manual sync

From `backend`, an administrator can run `npm.cmd run ad:sync` to perform one live import under their current Windows identity. That identity needs directory access, and the configured database connection needs sync permissions. The command skips the import if another sync is already running. It reports failures and exits with a nonzero status so the administrator can retry after resolving the error.

Run `npm.cmd run ad:service` to start the continuous worker in the foreground.
