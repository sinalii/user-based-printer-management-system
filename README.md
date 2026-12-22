# PrintPilot

| Folder | Responsibility |
| --- | --- |
| [agent](agent/) | Windows queue agent, setup, and local queue diagnostics |
| [backend](backend/) | PrintPilot API, AD import, quota decisions, agent registration, and PostgreSQL schema |
| [frontend](frontend/) | PrintPilot administrator and manager dashboards |

Install one Windows agent per PC that owns local print queues. A PC can be outside Active Directory. The service discovers printers and asks an administrator to approve each queue before monitoring. Install only on the spooler host for a Windows share. For PCs with independent direct connections to one printer, approve each PC separately. Reports count queues individually.

Apply the database migrations with `npx prisma migrate deploy` from `backend`, then build the Windows installer as described in the [agent setup guide](agent/README.md). See the [PrintPilot pilot guide](backend/PILOT.md) for the LAN build, AD import, dashboard access and quotas.
