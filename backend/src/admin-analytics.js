const { unconfirmedJobs, employeeKey, printHistory } = require("./print-history");
const { randomUUID } = require("node:crypto");
const { requirePermission } = require("./user-admin");
const { departmentScope, has } = require("./access-control");
const { decideJob } = require("./print-jobs");

const today = "(now() AT TIME ZONE 'Asia/Colombo')::date";
const jobDay = "(j.\"createdAt\" AT TIME ZONE 'Asia/Colombo')::date";

function printerDetails({ windowsQueue }) {
  if (windowsQueue != null && (typeof windowsQueue !== "string" ||
      windowsQueue.trim().length > 200 || windowsQueue.includes("\0") || windowsQueue.includes("\\"))) return null;
  return { windowsQueue: windowsQueue?.trim() || null };
}

function activeQueueStatus(status) {
  const flags = new Set((status || "").toLowerCase().split(",").map(flag => flag.trim()));
  const any = (...names) => names.some(name => flags.has(name));
  if (any("printed", "complete", "completed", "deleting", "deleted", "cancelled", "canceled")) return null;
  if (any("error", "offline", "paperout", "userintervention")) return "error";
  if (any("blocked", "stuck")) return "stuck";
  if (flags.has("paused")) return "paused";
  if (flags.has("printing")) return "printing";
  if (any("spooling", "renderinglocally", "restarted")) return "waiting";
  return flags.has("retained") ? null : "waiting";
}

function registerAdminAnalytics(router, pool) {
  router.get("/active-queue", requirePermission("agents.view"), async (_req, res) => {
    if (res.locals.dashboardUser.role !== "admin") return res.sendStatus(403);
    const { rows } = await pool.query(`
      SELECT j."windowsJobId", j."submittedAt", j.owner, j."sourceComputerName", j."documentName",
             j.pages, j.status, q.name AS printer,
             (a."queueHealthy" IS TRUE AND a."lastSeen" >= now() - interval '90 seconds') IS TRUE AS live
      FROM "PrintJob" j JOIN "WindowsAgent" a ON a.id = j."agentId"
      JOIN "PrinterQueue" q ON q.id = j."queueId" AND q.id = a."queueId"
      WHERE j.present IS TRUE AND j."printedPages" IS NULL
      ORDER BY j."submittedAt" DESC, j."queueId", j."jobId"`);
    res.json(rows.flatMap(job => {
      const state = activeQueueStatus(job.status);
      return state ? [{ ...job, state: job.live ? state : "unverified" }] : [];
    }));
  });

  router.get("/employee-activity", requirePermission("printjobs.view_all"), async (_req, res) => {
    const { rows } = await pool.query(`
      WITH activity AS (
        SELECT ${employeeKey} AS employee, j.owner, j."employeeName", j."departmentName",
               j."createdAt", j."queueId", j."jobId", j.pages, j.decision, j."printedPages"
        FROM ${printHistory} j
      ), latest AS (
        SELECT DISTINCT ON (employee) employee, owner, "employeeName", "departmentName", "createdAt",
             count(*) OVER by_employee AS jobs,
             COALESCE(sum("printedPages") OVER by_employee, 0) AS printed,
             COALESCE(sum(pages) FILTER (WHERE decision IN ('allow', 'observed')
               AND "printedPages" IS NULL) OVER by_employee, 0) AS unconfirmed,
             ${unconfirmedJobs} OVER by_employee AS "unconfirmedJobs"
      FROM activity j WINDOW by_employee AS (PARTITION BY employee)
      ORDER BY employee, "createdAt" DESC, "queueId", "jobId"
      )
      SELECT * FROM latest ORDER BY "createdAt" DESC, employee`);
    res.json(rows);
  });

  router.get("/jobs", requirePermission("printjobs.view_all"), async (req, res) => {
    const employee = req.query.employee ?? "";
    if (typeof employee !== "string" || employee.includes("\0")) return res.sendStatus(400);
    const term = req.query.search ?? "";
    const decision = req.query.decision ?? "";
    const period = req.query.period ?? "";
    const department = req.query.departmentId ?? "";
    const queueId = req.query.queueId ?? "";
    const offset = Number(req.query.offset ?? 0);
    if (typeof term !== "string" || term.length > 200 || typeof req.query.offset === "object" ||
        typeof department !== "string" || (department !== "" &&
          (!/^[1-9][0-9]{0,9}$/.test(department) || Number(department) > 2147483647)) ||
        typeof queueId !== "string" || queueId.length > 128 || queueId.includes("\0") ||
        !["", "allow", "hold", "block", "observed"].includes(decision) || !["", "today", "week", "month", "current-month"].includes(period) ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) return res.sendStatus(400);
    const daily = req.query.group === "employee";
    if (daily && (!department || !["", "today"].includes(period))) return res.sendStatus(400);
    const overview = req.query.group === "overview";
    const site = req.query.site ?? "";
    const date = req.query.date ?? "";
    const status = req.query.status ?? "";
    if (overview && (typeof site !== "string" || site.includes("\0") || typeof date !== "string" ||
        (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) ||
        !["", "Printed", "Blocked", "Held", "Unconfirmed"].includes(status))) return res.sendStatus(400);
    const filtered = `SELECT ${overview ? 'j."departmentId",' : ''} ${employeeKey} AS employee, j."jobId", j."userId", j.owner, j."employeeName", j."departmentName",
              j."queueId", q.name AS printer, j."sourceComputerName", j."documentName", j.pages,
              j.decision, j.reason, j."createdAt", j."printedPages"
       FROM ${printHistory} j
       JOIN "PrinterQueue" q ON q.id = j."queueId"
       WHERE ($1::text = '' OR strpos(lower(concat_ws(' ', j."jobId", j."userId", j.owner, j."employeeName",
              j."queueId", q.name, j."sourceComputerName", j."documentName", j."departmentName")), lower($1)) > 0)
         AND ($2::text = '' OR j.decision = $2)
         AND ($3::int IS NULL OR j."createdAt" >=
              ((${today} - $3)::timestamp AT TIME ZONE 'Asia/Colombo'))
         AND ($5::int IS NULL OR j."departmentId" = $5 OR (
              j."departmentId" IS NULL AND EXISTS (
                SELECT 1 FROM "DepartmentLookup" d WHERE d.id = $5
                  AND lower(btrim(d.name)) = lower(btrim(j."departmentName"))
              )))
         AND ($6::text = '' OR j."queueId" = $6)
         AND ($7::text = '' OR ${employeeKey} = $7)
         AND (NOT $8::boolean OR date_trunc('month', ${jobDay}) = date_trunc('month', ${today}))
         AND ($3::int IS DISTINCT FROM 0 OR ${jobDay} = ${today})`;
    const params = [term.trim(), decision, ({ today: 0, week: 6, month: 29 })[period] ?? null, offset,
      department === "" ? null : Number(department), queueId, employee, period === "current-month"];
    if (overview) {
      const { rows } = await pool.query(`
        WITH history AS (
          SELECT j.*, d.site, d."localName", CASE WHEN j.decision = 'block' THEN 'Blocked'
            WHEN j.decision = 'hold' THEN 'Held' WHEN j."printedPages" IS NOT NULL THEN 'Printed'
            ELSE 'Unconfirmed' END AS status
          FROM (${filtered}) j LEFT JOIN "SiteDepartment" d ON d.id = j."departmentId"
          WHERE ($9::text = '' OR d.site = $9) AND ($10::text = '' OR to_char(${jobDay}, 'YYYY-MM-DD') = $10)
        )
        SELECT *, count(*) OVER () AS total, sum("printedPages") OVER () AS printed,
          count(*) FILTER (WHERE status = 'Blocked') OVER () AS blocked
        FROM history WHERE $11::text = '' OR status = $11
        ORDER BY "createdAt" DESC, "queueId", "jobId" LIMIT 8 OFFSET $4`, [...params, site, date, status]);
      return res.json({ jobs: rows, hasNext: offset + rows.length < Number(rows[0]?.total ?? 0) });
    }
    // Page employees after grouping so a busy employee never spans summary pages.
    const sql = daily ? `
      WITH matching AS (
        SELECT j.*, ${jobDay} AS day FROM (${filtered}) j WHERE ${jobDay} <= ${today}
      )
      SELECT employee, json_agg(j ORDER BY "createdAt" DESC, "queueId", "jobId") AS entries
      FROM matching j WHERE day = (SELECT max(day) FROM matching)
      GROUP BY employee ORDER BY max("createdAt") DESC, employee LIMIT 51 OFFSET $4`
      : `${filtered} ORDER BY j."createdAt" DESC, j."queueId", j."jobId" LIMIT 51 OFFSET $4`;
    const { rows } = await pool.query(sql, params);
    res.json({ jobs: rows.slice(0, 50), hasNext: rows.length > 50 });
  });

  router.get("/print-preview/assignments", requirePermission("printjobs.view_all"), requirePermission("quotas.manage"), async (_req, res) => {
    const { rows } = await pool.query(
      'SELECT "computerName", e.username FROM "EmployeePcAssignment" a JOIN "Employee" e ON e.email=a.email ORDER BY username, "computerName"',
    );
    res.json(rows);
  });

  router.post("/print-preview", requirePermission("printjobs.view_all"), requirePermission("quotas.manage"), async (req, res) => {
    const { queueId, computerName, pages, copies, documentName } = req.body ?? {};
    if (typeof queueId !== "string" || queueId.length > 120 || typeof computerName !== "string" ||
        !computerName || computerName.length > 255 || typeof documentName !== "string" || documentName.length > 1024 ||
        !Number.isInteger(pages) || pages < 1 || !Number.isInteger(copies) || copies < 1) return res.sendStatus(400);
    const total = pages * copies;
    if (!Number.isSafeInteger(total) || total > 2147483647) return res.sendStatus(400);

    const client = await pool.connect();
    let preview;
    try {
      await client.query("BEGIN");
      const { rows: [assignment] } = await client.query(
        `SELECT e.username FROM "EmployeePcAssignment" a JOIN "Employee" e ON e.email=a.email
         WHERE a."computerName" = $1 AND EXISTS (SELECT 1 FROM "PrinterQueue" q WHERE q.id = $2)`, [computerName, queueId],
      );
      if (assignment) {
        preview = await decideJob(client, queueId, {
          jobId: randomUUID(), owner: assignment.username, pages: total, sourceComputerName: computerName,
          documentName: documentName.trim() || null,
        });
      }
    } finally {
      try { await client.query("ROLLBACK"); } finally { client.release(); }
    }
    if (!preview) return res.status(404).json({ error: "The printer or PC assignment is unavailable." });
    res.json({ decision: preview.decision, reason: preview.reason, department: preview.departmentName, pages: total });
  });

  router.put("/printers/:id/details", requirePermission("printers.manage"), async (req, res) => {
    const details = printerDetails(req.body ?? {});
    if (!details || !Object.hasOwn(req.body ?? {}, "windowsQueue"))
      return res.status(400).json({ error: "Provide a Windows queue name or null for local settings." });
    try {
      const { rowCount } = await pool.query(
        `UPDATE "PrinterQueue" SET
         "windowsQueue" = $2
       WHERE id = $1 AND NOT EXISTS (
         SELECT FROM "QueueRequest" r JOIN "WindowsAgent" a ON a.id=r.binding WHERE a."queueId"=$1)`,
        [req.params.id, details.windowsQueue],
      );
      res.sendStatus(rowCount ? 204 : 404);
    } catch (error) {
      if (error.constraint !== "PrinterQueue_central_config_check") throw error;
      res.status(400).json({ error: "Invalid Windows queue name." });
    }
  });

  router.put("/settings", requirePermission("system.settings.manage"), async (req, res) => {
    const { directorySyncEnabled, directorySyncIntervalMinutes, notificationsEnabled, operationalNote } = req.body ?? {};
    if (typeof directorySyncEnabled !== "boolean" || typeof notificationsEnabled !== "boolean" ||
        ![null, 15, 30, 60].includes(directorySyncIntervalMinutes) ||
        typeof operationalNote !== "string" || operationalNote.trim().length > 2000) return res.sendStatus(400);
    await pool.query(`WITH changed AS (
      UPDATE "SystemSetting" SET "directorySyncEnabled" = $1, "directorySyncIntervalMinutes" = $2,
        "notificationsEnabled" = $3, "operationalNote" = NULLIF($4, '')
      WHERE id = 1 AND ROW("directorySyncEnabled", "directorySyncIntervalMinutes", "notificationsEnabled", "operationalNote")
        IS DISTINCT FROM ROW($1::boolean, $2::int, $3::boolean, NULLIF($4::text, ''))
      RETURNING 1
    ) INSERT INTO "AdminAudit" (action, subject) SELECT 'System settings updated', $5 FROM changed`,
    [directorySyncEnabled, directorySyncIntervalMinutes, notificationsEnabled, operationalNote.trim(),
      res.locals.dashboardUser.username]);
    res.sendStatus(204);
  });

  router.post("/directory-sync", requirePermission("system.settings.manage"), async (_req, res) => {
    const result = await pool.query(`INSERT INTO "DirectorySyncRun" (status)
      SELECT 'queued' WHERE NOT EXISTS (SELECT 1 FROM "DirectorySyncRun" WHERE status IN ('queued', 'running'))
      ON CONFLICT DO NOTHING RETURNING id`);
    res.sendStatus(result.rowCount ? 202 : 409);
  });
}

async function adminAnalytics(pool, user) {
  const may = (code) => !user || has(user, code);
  const run = (allowed, sql, parameters) => allowed ? pool.query(sql, parameters) : { rows: [] };
  const allJobs = may("printjobs.view_all");
  const managePrinters = may("printers.manage");
  const [daily, printerState, activity, departments, decisions, approvals, sync, configuration] = await Promise.all([
    run(allJobs, `SELECT
      (SELECT count(*)::int FROM "PrintJob"
       WHERE "submittedAt" >= (${today}::timestamp AT TIME ZONE 'Asia/Colombo')
         AND "submittedAt" < ((${today} + 1)::timestamp AT TIME ZONE 'Asia/Colombo')) AS jobs,
      COALESCE(sum(j."printedPages"), 0) AS printed, ${unconfirmedJobs} AS "unconfirmedJobs",
      count(*) FILTER (WHERE j.decision = 'block')::int AS blocked,
      count(*) FILTER (WHERE j.decision = 'hold')::int AS held,
      count(*) FILTER (WHERE j.reason IN ('quota_exceeded', 'quota_not_configured'))::int AS "quotaExceptions"
      FROM "PrintJob" j WHERE (CASE WHEN j.decision IS NULL THEN j."submittedAt" ELSE j."createdAt" END AT TIME ZONE 'Asia/Colombo')::date = ${today}`),
    run(managePrinters || (allJobs && may("printers.view")), `SELECT q.id, q."windowsQueue",
        string_agg(DISTINCT a."computerName", ', ' ORDER BY a."computerName") AS hosts,
        string_agg(a.id, ', ' ORDER BY a.id) AS "registeredAgents"
      FROM "PrinterQueue" q LEFT JOIN "WindowsAgent" a ON a."queueId" = q.id
      WHERE q."deletedAt" IS NULL AND ($1::int[] IS NULL OR q."departmentId" = ANY($1)) GROUP BY q.id`,
      [managePrinters ? null : departmentScope(user)]),
    run(allJobs, `WITH volume AS (
        SELECT ${jobDay} AS day, sum(j."printedPages") AS pages
        FROM ${printHistory} j WHERE ${jobDay} BETWEEN ${today} - 6 AND ${today}
        GROUP BY 1
      )
      SELECT to_char(${today} - days.ago, 'YYYY-MM-DD') AS day, COALESCE(volume.pages, 0) AS pages
      FROM generate_series(6, 0, -1) AS days(ago)
      LEFT JOIN volume ON volume.day = ${today} - days.ago
      ORDER BY days.ago DESC`),
    run(allJobs, `SELECT COALESCE(d.name, j."departmentName") AS department,
        count(*) FILTER (WHERE j.decision <> 'observed')::int AS jobs,
        COALESCE(sum(j."printedPages"), 0) AS pages, ${unconfirmedJobs} AS "unconfirmedJobs",
        COALESCE(sum(j."printedPages") FILTER (WHERE ${jobDay} = ${today}), 0) AS "pagesToday"
      FROM ${printHistory} j LEFT JOIN "SiteDepartment" d ON d.id = j."departmentId"
      WHERE ${jobDay} BETWEEN ${today} - 29 AND ${today} GROUP BY 1 ORDER BY pages DESC, department`),
    run(allJobs, `SELECT j.decision, count(*)::int AS count FROM "PrintJob" j
      WHERE j.decision IS NOT NULL AND ${jobDay} >= ${today} - 29 GROUP BY j.decision ORDER BY j.decision`),
    run(may("quotas.approve"),
      'SELECT status, count(*)::int AS count FROM "QuotaRequest" GROUP BY status'),
    run(may("system.settings.manage"), `SELECT "startedAt", "finishedAt", status, "computerCount", error
      FROM "DirectorySyncRun" ORDER BY id DESC LIMIT 5`),
    run(may("system.settings.manage") || user?.role === "admin", `SELECT "directorySyncEnabled", "directorySyncIntervalMinutes", "notificationsEnabled", "operationalNote"
      FROM "SystemSetting" WHERE id = 1`),
  ]);
  return {
    today: daily.rows[0] ?? { jobs: 0, printed: 0, blocked: 0, held: 0, quotaExceptions: 0 },
    printerStates: printerState.rows, activity: activity.rows,
    departmentUsage: departments.rows, decisions: decisions.rows, approvals: approvals.rows, sync: sync.rows,
    configuration: configuration.rows[0] ?? {},
  };
}

module.exports = { activeQueueStatus, adminAnalytics, registerAdminAnalytics, printerDetails };
