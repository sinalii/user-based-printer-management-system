const { createHash } = require("node:crypto");
const { roleIds } = require("./roles");
const { has } = require("./access-control");

const { quotaUsage } = require("./print-history");

async function notifications(pool, user) {
  const admin = user.role === "admin";
  const executive = user.role === "executive";
  const manager = user.role === "manager";
  if (!admin && !executive && !manager) return { enabled: false, items: [] };

  const settings = await pool.query('SELECT "notificationsEnabled" FROM "SystemSetting" WHERE id = 1');
  if (!settings.rows[0]?.notificationsEnabled) return { enabled: false, items: [] };

  const may = permission => has(user, permission);
  const items = [];
  const add = (target, title, detail, time = null, id = null, version = time) => {
    const key = createHash("sha256").update(JSON.stringify([target, id, version])).digest("hex");
    items.push({ key, target, title, detail, time, id });
  };

  if (admin && may("printers.manage") && may("agents.manage")) {
    const { rows } = await pool.query(`SELECT h.id, h.host, count(*)::int AS total, max(r.created) AS latest
      FROM "QueueRequest" r JOIN "PrintHost" h ON h.id=r.installation
      WHERE r.present AND r.status='pending' GROUP BY h.id ORDER BY latest DESC`);
    for (const row of rows) add("printer-approvals", "Print agent awaiting approval",
      row.host + " ? " + row.total + " pending", row.latest, row.id, row.latest);
  }
  if (admin && may("quotas.approve")) {
    const { rows: [row] } = await pool.query(
      `SELECT count(*) FILTER (WHERE status = 'pending')::int AS total, max(id) AS latest FROM "QuotaRequest"`);
    if (row.total) add("quota-approvals", "Quota approvals", row.total + " pending quota requests", null, null, row.latest);
  }
  if (admin && may("managers.review")) {
    const { rows: [row] } = await pool.query(
      `SELECT count(*)::int AS total, (SELECT max("accessRequestedAt") FROM "User") AS latest FROM "User" u
       JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"
       WHERE u."accountEnabled" AND u."requestedDepartmentId" IS NOT NULL
         AND (u."roleId" IS NULL OR u."roleId" = ${roleIds.employee})`);
    if (row.total) add("manager-approvals", "Manager approvals", row.total + " pending manager requests", null, null, row.latest);
  }
  if ((admin || executive) && (may("printers.view") || may("printers.manage"))) {
    const { rows } = await pool.query(
      `SELECT q.id, q.name, count(a.id)::int AS agents FROM "PrinterQueue" q
       LEFT JOIN "WindowsAgent" a ON a."queueId" = q.id WHERE q."deletedAt" IS NULL GROUP BY q.id, q.name
       HAVING NOT COALESCE(bool_or(a."lastSeen" >= now() - interval '90 seconds' AND a."queueHealthy"), false)
       ORDER BY q.name`);
    if (admin) {
      for (const row of rows) add("printer", row.name, row.agents ? "No recent healthy printer check-in" : "No monitoring agent registered", null, row.id);
    } else if (rows.length) {
      add("printer-health", "Organization printer health", "Queues without a healthy check-in: " + rows.length,
        null, null, rows.map(row => row.id).sort());
    }
  }
  if (admin && may("system.settings.manage")) {
    const { rows: [sync] } = await pool.query(
      `SELECT status, "finishedAt" FROM "DirectorySyncRun"
       WHERE "finishedAt" IS NOT NULL ORDER BY "finishedAt" DESC, id DESC LIMIT 1`);
    if (sync?.status === "failed") add("directory-sync", "Directory sync failed", "Review the latest run in Settings.", sync.finishedAt);
  }
  if (executive && may("printjobs.view_all")) {
    const { rows: [row] } = await pool.query(
      `SELECT max("createdAt") FILTER (WHERE decision IN ('block', 'hold')) AS latest,
              count(*) FILTER (WHERE decision = 'block')::int AS blocked,
              count(*) FILTER (WHERE decision = 'hold')::int AS held
       FROM "PrintJob" WHERE "createdAt" >=
         (date_trunc('day', now() AT TIME ZONE 'Asia/Colombo') AT TIME ZONE 'Asia/Colombo')`);
    if (row.blocked || row.held) add("print-alerts", "Organization print alerts today", row.blocked + " blocked, " + row.held + " held", row.latest);
  }
  if ((executive || (manager && user.departmentId)) && (may("quotas.view") || may("quotas.manage"))) {
    const { rows } = await pool.query(
      `SELECT q.id, d.name, q.period, q.used, q.reserved, q.allocated, q."allocationChangedAt",
              q.used + q.reserved >= 0.8 * q.allocated AS warning
       FROM ${quotaUsage} q JOIN "SiteDepartment" d ON d.id = q."departmentId"
       WHERE ($1::int IS NULL OR q."departmentId" = $1)
         AND (now() AT TIME ZONE 'Asia/Colombo')::date BETWEEN q."startDate" AND q."endDate"
         AND (q.used + q.reserved >= 0.8 * q.allocated OR q."allocationChangedAt" >= now() - interval '30 days')
       ORDER BY warning DESC, q."allocationChangedAt" DESC NULLS LAST, d.name`, [manager ? user.departmentId : null]);
    for (const q of rows) {
      const label = q.used + q.reserved >= q.allocated ? "Quota exhausted" : q.warning ? "Quota running low" : "Quota updated";
      add("quota", label + " · " + q.name, q.period + " · " + q.used + " of " + q.allocated + " pages used, " + q.reserved + " reserved",
        q.warning ? null : q.allocationChangedAt, q.id, [label, q.allocationChangedAt]);
    }
  }
  if (manager && user.departmentId && may("quotas.request")) {
    const { rows } = await pool.query(
      `SELECT r.id, status, pages, quota_label(q."periodType",q."startDate") AS period, "decidedAt" FROM "QuotaRequest" r JOIN "DepartmentQuota" q ON q.id=r."quotaId"
       WHERE "departmentId" = $1 AND "requesterId" = $2 AND status IN ('approved', 'rejected')
         AND "decidedAt" >= now() - interval '30 days' ORDER BY "decidedAt" DESC, r.id DESC`,
      [user.departmentId, user.id]);
    for (const r of rows) add("request", "Request #" + r.id + " " + r.status, r.pages + " pages · " + r.period, r.decidedAt, r.id);
  }
  return { enabled: true, items };
}

module.exports = { notifications };
