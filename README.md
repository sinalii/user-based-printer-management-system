# PrintPilot

| Folder | Responsibility |
| --- | --- |
| [agent](agent/) | Windows queue agent, setup, and local queue diagnostics |
| [backend](backend/) | PrintPilot API, AD import, quota decisions, agent registration, and PostgreSQL schema |
| [frontend](frontend/) | PrintPilot administrator and manager dashboards |

Install an agent on each Windows host that owns a monitored queue. Each agent configuration is bound to a computer and a registered queue. For multiple queues on the same host, use a separate agent ID per queue.

See the [agent setup guide](agent/README.md) for deployment and the [PrintPilot pilot guide](backend/PILOT.md) for AD import, dashboard access, and quotas.
