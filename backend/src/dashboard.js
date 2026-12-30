const { transaction } = require("./transaction");
const { includeEarlierPrints } = require("./quota-accounting");
const { roleIds } = require("./roles");
const { printerHealth, recent } = require("./printer-health");
const { renewQuotas } = require("./quota-renewal");
const { weeklyPrintUsage, unconfirmedJobs, adminQuotaUsage, employeeKey, printHistory, quotaUsage, withMonthlyAllowance } = require("./print-history");
const { notificationFeed, markRead } = require("./notification-history");
const { sessionToken } = require("./dashboard-auth");
const { pendingAccess, accountAccess, has, printScope, departmentScope, scopedJobs } = require("./access-control");
const { sendReport } = require("./reports");

const personalUsageRole = (user) => ["admin", "manager"].includes(user.role);
const jobBreakdownFor = role => role === "manager"
  ? `count(j."jobId") FILTER (WHERE j.decision = 'block') AS "blockedJobs"`
  : `${unconfirmedJobs} AS "unconfirmedJobs"`;
const personalDepartmentId = (user) => user.role === "manager" ? user.departmentId : user.homeDepartmentId;
const canViewPersonalJobs = (user) => has(user, "printjobs.view_own") ||
  (personalUsageRole(user) && (has(user, "printjobs.view_all") || has(user, "printjobs.view_department")));

function personalJobScope(user) {
  if (has(user, "printjobs.view_own") || has(user, "printjobs.view_all")) return null;
  const departmentId = personalDepartmentId(user);
  return departmentId == null ? [] : [departmentId];
}

function validQuotaPeriod(value) {
  if (typeof value !== "string" || value.startsWith("0000-")) return false;
  const weekly = value.endsWith("-W");
  const day = weekly ? value.slice(0, -2) : value;
  if (!/^\d{4}-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(day)) return false;
  if (day.length === 7) return !weekly;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day &&
    (!weekly || date.getUTCDay() === 1);
}

function registerDashboard(app, pool) {
  app.use("/api/dashboard", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const session = sessionToken(req);
    if (!session) return res.sendStatus(401);
    const { rows: [user] } = await pool.query(
      `${accountAccess}
       JOIN "DashboardSession" s ON s."userId" = u.id
       WHERE s."tokenHash" = $1 AND s."expiresAt" > now() AND u."accountEnabled"
         AND (u."workEmail" IS NULL OR e.email IS NOT NULL)`,
      [session],
    );
    if (!user?.role || user.isSignupPending) return res.sendStatus(401);
    if (user.mustChangePassword) return res.status(403).json({ code: "PASSWORD_CHANGE_REQUIRED", error: "Change your temporary password to continue." });
    // Employees must never receive shared history through the admin or report routes.
    if (user.role === "employee") {
      user.permissions = user.permissions.filter(code => !["agents.view", "printjobs.view_all", "printjobs.view_department",
        "reports.view_all", "reports.view_department"].includes(code));
    }
    res.locals.dashboardUser = user;
    next();
  });

  app.get("/api/dashboard/notifications", async (_req, res) => {
    await renewQuotas(pool);
    res.json(await notificationFeed(pool, res.locals.dashboardUser));
  });

  app.patch("/api/dashboard/notifications/read", async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => Number.isInteger(id) && id > 0 && id <= 2147483647))
      return res.sendStatus(400);
    await markRead(pool, res.locals.dashboardUser, ids);
    res.sendStatus(204);
  });

  app.get("/api/dashboard/profile", async (_req, res) => {
    const user = res.locals.dashboardUser;
    const { rows: [profile] } = await pool.query(
      `SELECT u."employeeId", COALESCE(d.name, e.department) AS department
       FROM "User" u LEFT JOIN "EmployeePrintRoster" e
         ON e.username = u."printUsername" AND e.email = u."workEmail"
       LEFT JOIN "SiteDepartment" d ON d.id = $2
       WHERE u.id = $1`, [user.id, personalDepartmentId(user)],
    );
    if (!profile) return res.sendStatus(401);
    res.json({
      ...profile, name: user.displayName || user.username, email: user.workEmail,
      role: user.role, enabled: user.accountEnabled,
      localPassword: user.passwordHash.startsWith("scrypt:"),
    });
  });

  app.get("/api/dashboard/account-requests", async (_req, res) => {
    if (!has(res.locals.dashboardUser, "managers.review")) return res.sendStatus(403);
    const { rows } = await pool.query(
      `SELECT u.id, u."printUsername" AS username, u."displayName", u."workEmail" AS email,
              CASE WHEN u."isEmployeeSignup" THEN 'employee' ELSE 'manager' END AS role, u."isSignupPending" AS signup,
              COALESCE(d.name, e.department) AS department, u."accessRequestedAt"
       FROM "User" u JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"
       LEFT JOIN "SiteDepartment" d ON d.id = u."requestedDepartmentId"
       WHERE ${pendingAccess}
       ORDER BY u."accessRequestedAt", u.id`, [res.locals.dashboardUser.role === "admin"],
    );
    res.json(rows);
  });

  app.put("/api/dashboard/account-requests/:id", async (req, res) => {
    const actor = res.locals.dashboardUser;
    if (!has(actor, "managers.review")) return res.sendStatus(403);
    const id = Number(req.params.id);
    if (id === actor.id) return res.sendStatus(403);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647 || req.body?.identityConfirmed !== true) {
      return res.status(400).json({ error: "Confirm the applicant's identity before approving." });
    }
    const { rowCount } = await pool.query(
      `WITH pending AS MATERIALIZED (
         SELECT u.id, u."requestedDepartmentId", u."isEmployeeSignup"
         FROM "User" u JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"
         WHERE u.id = $2 AND ${pendingAccess}
           AND (NOT u."isSignupPending" OR u."isEmployeeSignup" OR $3::text = u.id::text)
         FOR UPDATE OF u
       ), approved AS (
         UPDATE "User" u SET "departmentId" = p."requestedDepartmentId",
           "requestedDepartmentId" = NULL, "isSignupPending" = false, "isEmployeeSignup" = false,
           "roleId" = CASE WHEN p."isEmployeeSignup" THEN ${roleIds.employee} ELSE ${roleIds.manager} END
         FROM pending p WHERE u.id = p.id RETURNING u.id, p."requestedDepartmentId"
       ), revoked AS (
         DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM approved)
       )
       SELECT id FROM approved`, [actor.role === "admin", id, typeof req.body?.requestReference === "string" ? req.body.requestReference.trim() : null],
    );
    res.sendStatus(rowCount ? 204 : 409);
  });

  app.delete("/api/dashboard/account-requests/:id", async (req, res) => {
    if (!has(res.locals.dashboardUser, "managers.review")) return res.sendStatus(403);
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.sendStatus(400);
    const result = await pool.query(
      `UPDATE "User" u SET "requestedDepartmentId" = NULL, "isSignupPending" = false, "isEmployeeSignup" = false,
         "accountEnabled" = CASE WHEN u."isSignupPending" THEN false ELSE u."accountEnabled" END,
         "passwordHash" = CASE WHEN u."isSignupPending" THEN 'rejected-signup' ELSE u."passwordHash" END
       WHERE u.id = $2 AND ${pendingAccess}`, [res.locals.dashboardUser.role === "admin", id],
    );
    res.sendStatus(result.rowCount ? 204 : 409);
  });

  app.post("/api/dashboard/manager-request", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (user.role !== "employee" || !user.rosterActive) return res.sendStatus(403);
    if (user.requestedDepartmentId !== null) return res.status(409).json({ error: "A request is already pending." });
    const { departmentId } = req.body ?? {};
    if (!Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647) return res.sendStatus(400);
    const result = await pool.query(
      `UPDATE "User" u SET "requestedDepartmentId" = d.id, "accessRequestedAt" = now()
       FROM "Department" d WHERE u.id = $1 AND d.id = $2 AND u."accountEnabled" AND u."requestedDepartmentId" IS NULL
         AND u."roleId" = ${roleIds.employee}`, [user.id, departmentId],
    );
    res.sendStatus(result.rowCount ? 201 : 409);
  });

  app.get("/api/dashboard/manager-request/departments", async (_req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "departments.view") || user.role !== "employee") return res.sendStatus(403);
    const { rows } = await pool.query('SELECT id, name FROM "SiteDepartment" ORDER BY name, id');
    res.json(rows);
  });

  app.get("/api/dashboard/reports/usage", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "reports.export") ||
        !["reports.view_all", "reports.view_department", "reports.view_own"].some((permission) => has(user, permission))) {
      return res.sendStatus(403);
    }
    const period = req.query.period ?? null;
    if (period !== null && (typeof period !== "string" || !/^\d{4}(-(?:0[1-9]|1[0-2]))?$/.test(period))) {
      return res.sendStatus(400);
    }
    const result = await pool.query(
      `SELECT j."departmentName" AS department, j.owner, j."employeeName" AS employee,
              to_char(j."createdAt" AT TIME ZONE 'Asia/Colombo', 'YYYY-MM') AS month,
              count(*) AS jobs, COALESCE(sum(j."printedPages"), 0) AS printed_pages
       FROM ${printHistory} j WHERE ${scopedJobs}
         AND ($3::text IS NULL OR to_char(j."createdAt" AT TIME ZONE 'Asia/Colombo', 'YYYY-MM') LIKE $3 || '%')
       GROUP BY 1, 2, 3, 4 ORDER BY 4 DESC, 1, 2`,
      [...printScope(user, "reports"), period],
    );
    return sendReport(res, "print-usage", result, req.query.format);
  });

  function readQuotas(user) {
    const scope = departmentScope(user);
    const showObservations = user.role === "admin" && has(user, "printjobs.view_all");
    return (has(user, "quotas.view") || has(user, "quotas.history.view") || has(user, "quotas.manage")) ? pool.query(
        `SELECT d.id AS "departmentId", d.name AS department, q.id AS "quotaId", q."periodType", q.period, q."recurringAllowance",
                to_char(q."startDate", 'YYYY-MM-DD') AS "startDate",
                to_char(q."endDate", 'YYYY-MM-DD') AS "endDate", q.allocated, q.used,
                q."normalPages", q.reserved${showObservations ? ', q."observedPages"' : ''}
         FROM ${withMonthlyAllowance(showObservations ? adminQuotaUsage : quotaUsage)} q JOIN "SiteDepartment" d ON d.id = q."departmentId"
         WHERE ($1::int[] IS NULL OR q."departmentId" = ANY($1))
           AND CASE WHEN q."endDate" < (now() AT TIME ZONE 'Asia/Colombo')::date
                    THEN $3::boolean ELSE $2::boolean END
         ORDER BY q.period DESC, d.name`,
        [has(user, "quotas.manage") ? null : scope,
          has(user, "quotas.view") || has(user, "quotas.manage"),
          has(user, "quotas.history.view") || has(user, "quotas.manage")],
      ) : { rows: [] };
  }

  app.get("/api/dashboard/quotas", async (_req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "quotas.manage")) return res.sendStatus(403);
    await renewQuotas(pool);
    res.json((await readQuotas(user)).rows);
  });

  function personalQuotas(user) {
    const departmentId = personalDepartmentId(user);
    const canViewHistory = canViewPersonalJobs(user);
    return departmentId != null && has(user, "quotas.view") ? pool.query(
        `SELECT q.id AS "quotaId", q."periodType", q.period, q.allocated, q.used, q.reserved, to_char(q."startDate", 'YYYY-MM-DD') AS "startDate",
                 to_char(q."endDate", 'YYYY-MM-DD') AS "endDate",
                 q."normalPages", CASE WHEN $3::boolean THEN personal.pages END AS "personalPages"
         FROM ${withMonthlyAllowance(quotaUsage)} q
         CROSS JOIN LATERAL (
           SELECT COALESCE(sum(c."printedPages"), 0) AS pages FROM ${printHistory} j
           JOIN "PrintJob" c ON c."queueId"=j."queueId" AND c."jobId"=j."jobId"
           WHERE $3::boolean AND j."userId"=$2 AND q.id=ANY(c."quotaIds") AND c."printedPages" IS NOT NULL
         ) personal
         WHERE q."departmentId" = $1 AND (now() AT TIME ZONE 'Asia/Colombo')::date BETWEEN q."startDate" AND q."endDate"
         ORDER BY q."endDate", q.period`, [departmentId, user.id, canViewHistory],
      ) : { rows: [] };
  }

  async function employeeOverview(user, currentMonth) {
    const [department, quotas, totals] = await Promise.all([
      user.homeDepartmentId == null ? { rows: [] } :
        pool.query('SELECT name FROM "SiteDepartment" WHERE id = $1', [user.homeDepartmentId]),
      personalQuotas(user),
      canViewPersonalJobs(user) ? pool.query(
        `SELECT count(*)::int AS jobs, COALESCE(sum(j."printedPages"), 0) AS "printedPages",
                count(*) FILTER (WHERE j."printedPages" > 0 AND j.decision IN ('allow','observed'))::int AS printed,
                count(*) FILTER (WHERE j.decision = 'block')::int AS blocked,
                count(*) FILTER (WHERE j.decision = 'hold')::int AS held
         FROM ${printHistory} j WHERE j."userId" = $1 AND ${currentMonth}`, [user.id],
      ) : { rows: [] },
    ]);
    return {
      role: user.role, roles: [user.role], username: user.username, displayName: user.displayName,
      permissions: user.permissions.filter(code => ["printjobs.view_own", "quotas.view"].includes(code)),
      department: department.rows[0]?.name ?? null, quotas: quotas.rows, personalTotals: totals.rows[0] ?? null,
    };
  }

  app.get("/api/dashboard", async (_req, res) => {
    await renewQuotas(pool);
    const user = res.locals.dashboardUser;
    const { username, role, permissions } = user;
    const currentMonth = `to_char(j."createdAt" AT TIME ZONE 'Asia/Colombo', 'YYYY-MM') =
      to_char(now() AT TIME ZONE 'Asia/Colombo', 'YYYY-MM')`;
    if (role === "employee") return res.json(await employeeOverview(user, currentMonth));
    const scope = departmentScope(user);
    const jobParams = printScope(user);
    const managedDepartmentId = user.departmentId;
    const reporting = ["reports.view_all", "reports.view_department", "reports.view_own"].some((permission) => has(user, permission));
    const reportParams = printScope(user, "reports");
    const jobBreakdown = jobBreakdownFor(role);
    const showDepartmentWeek = role === "manager" && managedDepartmentId != null &&
      ["printjobs.view_department", "printjobs.view_all", "reports.view_department", "reports.view_all"].some(code => has(user, code));
    const [jobs, quotas, departments, agents, printers, requests, totals, requestableQuotas, contributions, week] = await Promise.all([
      role === "manager" ? pool.query(
        `SELECT j.*, ${employeeKey} AS "employeeKey", q.name AS printer
         FROM ${printHistory} j JOIN "PrinterQueue" q ON q.id = j."queueId"
         WHERE ${scopedJobs} AND j."departmentId" = $3
           AND (j."createdAt" AT TIME ZONE 'Asia/Colombo')::date = (now() AT TIME ZONE 'Asia/Colombo')::date
         ORDER BY j."createdAt" DESC, j."queueId", j."jobId"`,
        [...jobParams, managedDepartmentId],
      ) : pool.query(
        `SELECT j."jobId", j."queueId", j."userId", j.owner, j."employeeName", j."departmentName", j.pages, j."printedPages", j."sourceComputerName", j."documentName",
                j.decision, j.reason, j."queueStatus", j."createdAt", q.name AS printer
         FROM ${printHistory} j JOIN "PrinterQueue" q ON q.id = j."queueId"
         WHERE ${scopedJobs}
         ORDER BY j."createdAt" DESC, j."queueId", j."jobId" LIMIT 100`,
        jobParams,
      ),
      readQuotas(user),
      has(user, "departments.view") ? pool.query(
        'SELECT id, name FROM "SiteDepartment" WHERE ($1::int[] IS NULL OR id = ANY($1)) ORDER BY name', [scope],
      ) : { rows: [] },
      has(user, "agents.view") ? pool.query(
        `SELECT a.id, a."computerName", q.name AS printer, a."lastSeen", a."queueHealthy",
                a."appliedConfigVersion",
                CASE WHEN q."windowsQueue" IS NOT NULL THEN q."configVersion" END AS "configVersion",
                COALESCE(${recent}, false) AS online
         FROM "WindowsAgent" a JOIN "PrinterQueue" q ON q.id = a."queueId"
         WHERE q."deletedAt" IS NULL AND ($1::int[] IS NULL OR q."departmentId" = ANY($1)) ORDER BY a.id`,
        [scope],
      ) : { rows: [] },
      has(user, "printers.view") ? pool.query(
        `SELECT q.id, q.name, count(j."jobId")::int AS jobs,
                COALESCE(sum(j."printedPages"), 0) AS pages, ${jobBreakdown},
                max(j."createdAt") FILTER (WHERE NOT $2::boolean OR j.decision <> 'block') AS "lastActivity",
                EXISTS (SELECT 1 FROM "WindowsAgent" a WHERE a."queueId" = q.id) AS monitored,
                ${printerHealth}
         FROM "PrinterQueue" q LEFT JOIN ${printHistory} j ON j."queueId" = q.id
           AND (NOT $2::boolean OR j.decision IN ('allow', 'observed', 'block'))
           AND ($1::int[] IS NULL OR j."departmentId" = ANY($1))
         WHERE q."deletedAt" IS NULL AND ($1::int[] IS NULL OR q."departmentId" = ANY($1)
           OR (NOT $2::boolean AND j."jobId" IS NOT NULL))
         GROUP BY q.id ORDER BY q.name, q.id`,
        [scope, role === "manager"],
      ) : { rows: [] },
      (has(user, "quotas.request") || has(user, "quotas.approve")) ? pool.query(
        `SELECT r.id, d.name AS department, u."printUsername" AS username, q.period, q."periodType", r.pages, r.reason, r.status, r."createdAt"
         FROM "QuotaRequest" r JOIN "DepartmentQuotaUsage" q ON q.id=r."quotaId" JOIN "SiteDepartment" d ON d.id=q."departmentId"
         JOIN "User" u ON u.id = r."requesterId"
         WHERE ($1::int[] IS NULL OR q."departmentId" = ANY($1))
         ORDER BY r."createdAt" DESC, r.id DESC LIMIT 100`,
        [has(user, "quotas.approve") ? null : managedDepartmentId == null ? [] : [managedDepartmentId]],
      ) : { rows: [] },
      reporting ? pool.query(
          `SELECT count(*)::int AS jobs, COALESCE(sum(j."printedPages"), 0) AS "printedPages", ${jobBreakdown}
           FROM ${printHistory} j WHERE ${scopedJobs} AND ${currentMonth}`, reportParams,
      ) : { rows: [] },
      has(user, "quotas.request") && managedDepartmentId != null ? pool.query(
        `SELECT d.name AS department, q.id AS "quotaId", q."periodType", q.period, q.allocated
         FROM "DepartmentQuotaUsage" q JOIN "SiteDepartment" d ON d.id = q."departmentId"
         WHERE q."departmentId" = $1 AND (now() AT TIME ZONE 'Asia/Colombo')::date BETWEEN q."startDate" AND q."endDate"
         ORDER BY q."endDate", q.period`, [managedDepartmentId],
      ) : { rows: [] },
      role !== "admin" && reporting ? pool.query(
        `SELECT j."departmentId", j."departmentName" AS department, ${employeeKey} AS "employeeKey",
                max(COALESCE(j."employeeName", j.owner)) AS employee, max(j.owner) AS owner,
                count(*)::int AS jobs, COALESCE(sum(j."printedPages"), 0) AS "printedPages", ${jobBreakdown}
         FROM ${printHistory} j WHERE ${scopedJobs} AND ${currentMonth}
         GROUP BY 1, 2, 3 ORDER BY 2, 7 DESC, 4 LIMIT 500`, reportParams,
      ) : { rows: [] },
      showDepartmentWeek ? weeklyPrintUsage(pool, managedDepartmentId) : { rows: [] },
    ]);
    res.json({
      role, roles: [role], permissions, username, displayName: user.displayName,
      totals: totals.rows[0] ?? null, contributions: contributions.rows, departmentWeek: week.rows,
      managerRequestPending: user.requestedDepartmentId !== null,
      managedDepartmentId, managedDepartmentIds: managedDepartmentId === null ? [] : [managedDepartmentId],
      jobs: jobs.rows, quotas: quotas.rows, departments: departments.rows,
      agents: agents.rows, printers: printers.rows, requests: requests.rows,
      requestableQuotas: requestableQuotas.rows,
    });
  });

  app.get("/api/dashboard/contributions/jobs", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!["reports.view_all", "reports.view_department", "reports.view_own"].some(permission => has(user, permission)))
      return res.sendStatus(403);
    if (user.role === "employee") return res.sendStatus(403);
    const { employeeKey: employee = "", departmentId = "", department = "", offset = "0" } = req.query;
    if (typeof employee !== "string" || !employee || employee.length > 255 || employee.includes("\0") ||
        typeof departmentId !== "string" || (departmentId !== "" &&
          (!/^[1-9][0-9]{0,9}$/.test(departmentId) || Number(departmentId) > 2147483647)) ||
        typeof department !== "string" || department.length > 120 || department.includes("\0") ||
        typeof offset !== "string" || !/^\d{1,10}$/.test(offset) || Number(offset) > 2147483647)
      return res.sendStatus(400);

    const reportScope = printScope(user, "reports");
    const currentMonth = `to_char(j."createdAt" AT TIME ZONE 'Asia/Colombo', 'YYYY-MM') =
      to_char(now() AT TIME ZONE 'Asia/Colombo', 'YYYY-MM')`;
    const { rows } = await pool.query(
      `SELECT j."jobId", j."userId", j.owner, COALESCE(j."employeeName", j.owner) AS "employeeName",
          j."departmentName", j."queueId", q.name AS printer, j."sourceComputerName", j."documentName",
          j.pages, j.decision, j.reason, j."queueStatus", j."createdAt", j."printedPages"
       FROM ${printHistory} j
       JOIN "PrinterQueue" q ON q.id = j."queueId"
       WHERE ${scopedJobs} AND ${currentMonth}
         AND ${employeeKey} = $3
         AND j."departmentId" IS NOT DISTINCT FROM $4::int
         AND j."departmentName" IS NOT DISTINCT FROM NULLIF($5::text, '')
       ORDER BY j."createdAt" DESC, j."queueId", j."jobId" LIMIT 51 OFFSET $6`,
      [...reportScope, employee, departmentId === "" ? null : Number(departmentId), department, Number(offset)],
    );
    res.json({ jobs: rows.slice(0, 50), hasNext: rows.length > 50 });
  });

  app.get("/api/dashboard/jobs/mine", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!canViewPersonalJobs(user)) return res.sendStatus(403);
    const { search = "", decision = "", offset = "0" } = req.query;
    if (typeof search !== "string" || search.length > 200 || search.includes("\0") ||
        !["", "allow", "hold", "block", "observed"].includes(decision) ||
        typeof offset !== "string" || !/^\d{1,10}$/.test(offset) || Number(offset) > 2147483647)
      return res.sendStatus(400);
    const { rows } = await pool.query(
      `SELECT j."jobId", j."queueId", j."documentName", j.pages, j."printedPages", j.decision, j.reason, j."queueStatus", j."createdAt", q.name AS printer
       FROM ${printHistory} j JOIN "PrinterQueue" q ON q.id = j."queueId"
       WHERE j."userId" = $1 AND ($2::text = '' OR j.decision = $2)
         AND ($3::text = '' OR strpos(lower(concat_ws(' ', j."jobId", j."documentName", q.name, q.id)), lower($3)) > 0)
         AND ($5::int[] IS NULL OR j."departmentId" = ANY($5))
       ORDER BY j."createdAt" DESC, j."queueId", j."jobId" LIMIT 21 OFFSET $4`,
      [user.id, decision, search.trim(), Number(offset), personalJobScope(user)],
    );
    res.json({ jobs: rows.slice(0, 20), hasNext: rows.length > 20 });
  });

  app.get("/api/dashboard/personal", async (_req, res) => {
    await renewQuotas(pool);
    const user = res.locals.dashboardUser;
    if (!personalUsageRole(user)) return res.sendStatus(403);
    const departmentId = personalDepartmentId(user);
    const canViewHistory = canViewPersonalJobs(user);
    const [department, totals, quotas] = await Promise.all([
      departmentId == null ? { rows: [] } :
        pool.query('SELECT name FROM "SiteDepartment" WHERE id = $1', [departmentId]),
      canViewHistory ? pool.query(
        `SELECT count(*) AS jobs, COALESCE(sum(j."printedPages"), 0) AS "printedPages", ${jobBreakdownFor(user.role)}
         FROM ${printHistory} j WHERE "userId" = $1 AND ($2::int[] IS NULL OR "departmentId" = ANY($2))`,
        [user.id, personalJobScope(user)],
      ) : { rows: [] },
      personalQuotas(user),
    ]);
    res.json({ department: department.rows[0]?.name ?? null,
      totals: totals.rows[0] ?? null, quotas: quotas.rows, canViewQuota: has(user, "quotas.view") });
  });

  app.post("/api/dashboard/requests", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "quotas.request")) return res.sendStatus(403);
    const { departmentId, period, pages, reason } = req.body ?? {};
    if (!validQuotaPeriod(period) ||
        !Number.isInteger(pages) || pages < 1 || pages > 2147483647 ||
        typeof reason !== "string" || !reason.trim() || reason.trim().length > 1000) {
      return res.status(400).json({ error: "Choose a quota plan and enter additional pages and a reason." });
    }
    const assignedDepartment = user.role === "employee" ? user.homeDepartmentId : user.departmentId;
    const selectedDepartment = departmentId ?? assignedDepartment;
    if (!Number.isInteger(selectedDepartment) || selectedDepartment < 1 || selectedDepartment > 2147483647) {
      return res.status(400).json({ error: "Choose a department." });
    }
    if (user.role !== "admin" && assignedDepartment !== selectedDepartment) return res.sendStatus(403);
    const { rowCount } = await pool.query(
      `INSERT INTO "QuotaRequest" ("quotaId", "requesterId", pages, reason)
       SELECT id, $3, $4, $5 FROM "DepartmentQuotaUsage"
       WHERE "departmentId" = $1 AND period = $2
         AND (now() AT TIME ZONE 'Asia/Colombo')::date BETWEEN "startDate" AND "endDate"`,
      [selectedDepartment, period, user.id, pages, reason.trim()],
    );
    if (!rowCount) return res.status(409).json({ error: "This quota plan is no longer active or is unavailable. Refresh to see available plans." });
    res.sendStatus(201);
  });

  app.patch("/api/dashboard/requests/:id", async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "quotas.approve")) return res.sendStatus(403);
    const id = Number(req.params.id);
    const { status } = req.body ?? {};
    if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !["approved", "rejected"].includes(status)) {
      return res.sendStatus(400);
    }
    try {
      const { rowCount } = await pool.query(
        `WITH reviewed AS (
           UPDATE "QuotaRequest" SET status = $2, "decidedAt" = now() WHERE id = $1 AND status = 'pending'
           RETURNING "quotaId", pages
         ), increased AS (
           UPDATE "DepartmentQuota" q SET allocated = q.allocated + r.pages, "allocationChangedAt" = now() FROM reviewed r
           WHERE $2 = 'approved' AND q.id = r."quotaId"
         )
         SELECT 1 FROM reviewed`,
        [id, status],
      );
      if (!rowCount) return res.status(409).json({ error: "This request is no longer pending." });
      res.sendStatus(204);
    } catch (error) {
      if (error.code !== "22003") throw error;
      res.status(409).json({ error: "Approval would exceed the maximum page allowance." });
    }
  });

  const saveQuota = async (req, res) => {
    const user = res.locals.dashboardUser;
    if (!has(user, "quotas.manage")) return res.sendStatus(403);
    const { departmentId, period, periodType, allocated, endDate, startDate, autoRenew } = req.body ?? {};
    const creating = req.method === "POST";
    if (!Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647 ||
        (creating ? !["monthly", "weekly", "daily"].includes(periodType) : !validQuotaPeriod(period)) ||
        !Number.isInteger(allocated) || allocated < 0 || allocated > 2147483647) {
      return res.status(400).json({ error: "Enter a department, quota period, and page allowance." });
    }
    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
    const monthly = creating ? periodType === "monthly" : period.length === 7;
    const renewal = autoRenew ?? req.body?.repeatMonthly;
    const repeat = renewal ?? (creating && monthly);
    const start = startDate ?? (creating ? today : null);
    if (typeof repeat !== "boolean" ||
        (start != null && (!validQuotaPeriod(start) || start.length !== 10))) {
      return res.status(400).json({ error: "Choose a valid start date and renewal setting." });
    }
    const first = creating ? start : monthly ? period + "-01" : period.slice(0, 10);
    const last = new Date(first + "T00:00:00Z");
    if (monthly) last.setUTCMonth(last.getUTCMonth() + 1, 0);
    else if (creating ? periodType === "weekly" : period.endsWith("-W")) {
      last.setUTCDate(last.getUTCDate() + (7 - last.getUTCDay()) % 7);
    }
    const lastDay = last.toISOString().slice(0, 10);
    if ((start && (start < first || start > lastDay)) || (repeat && endDate && endDate !== lastDay)) {
      return res.status(400).json({ error: "Keep the start date within the plan period. Repeating plans end on the last day of their period." });
    }
    const earliestEnd = start ?? first;
    if (endDate != null && (!validQuotaPeriod(endDate) || endDate.length !== 10 || endDate < earliestEnd)) {
      return res.status(400).json({ error: "Enter an end date on or after the start date." });
    }
    const writePlan = creating ? `
      INSERT INTO "DepartmentQuota" ("departmentId","periodType",allocated,"recurringAllowance","allocationChangedAt","startDate","endDate")
      SELECT id,$2::"QuotaPeriodType",$3::int,CASE WHEN $6::boolean THEN $3::int END,now(),$5::date,
        COALESCE($4::date, CASE $2::text
          WHEN 'monthly' THEN (date_trunc('month',$5::date::timestamp) + interval '1 month - 1 day')::date
          WHEN 'weekly' THEN date_trunc('week',$5::date::timestamp)::date + 6
          ELSE $5::date END)
      FROM "Department" WHERE id=$1 ON CONFLICT DO NOTHING` : `
      UPDATE "DepartmentQuota" SET allocated=$3::int, "allocationChangedAt"=now(),
        "startDate"=COALESCE($5::date,"startDate"),
        "recurringAllowance"=CASE
          WHEN $6::boolean IS NULL THEN "recurringAllowance"
          WHEN $6 AND allocated=$3 AND "recurringAllowance" IS NOT NULL THEN "recurringAllowance"
          WHEN $6 THEN $3::int END,
        "endDate"=COALESCE($4::date, ${endDate === undefined && !repeat ? '"endDate"' : `CASE "periodType"
          WHEN 'monthly' THEN (date_trunc('month',"startDate"::timestamp) + interval '1 month - 1 day')::date
          WHEN 'weekly' THEN date_trunc('week',"startDate"::timestamp)::date + 6
          ELSE "startDate" END`})
      WHERE "departmentId"=$1 AND quota_label("periodType","startDate")=$2`;
    let result;
    try {
      result = await transaction(pool, async client => {
        const saved = await client.query(
          `WITH saved AS (
             ${writePlan} RETURNING id,"periodType",allocated,"startDate","endDate",used,reserved
           )
           SELECT s.id AS "quotaId", s."periodType", quota_label(s."periodType",s."startDate") AS period,
                  s.allocated, s.used::double precision AS used,
                  s.reserved::double precision AS reserved,
                  to_char(s."startDate", 'YYYY-MM-DD') AS "startDate",
                  to_char(s."endDate", 'YYYY-MM-DD') AS "endDate"
           FROM saved s`,
          [departmentId, creating ? periodType : period, allocated, endDate ?? null, start,
            creating ? repeat : renewal ?? null],
        );
        if (creating && saved.rowCount) {
          const plan = saved.rows[0];
          plan.used = await includeEarlierPrints(client, plan.quotaId) ?? plan.used;
        }
        return saved;
      });
    } catch (error) {
      if (error.constraint === "DepartmentQuota_renewal")
        return res.status(400).json({ error: "Repeating plans must end at the period boundary." });
      if (error.constraint !== "DepartmentQuota_date_order_check") throw error;
      return res.status(400).json({ error: "Enter an end date on or after the plan's saved start date." });
    }
    if (!result.rowCount && creating)
      return res.status(409).json({ error: "A plan already exists for this period or the department is unavailable. Use Adjust to edit an existing plan." });
    if (!result.rowCount) return res.sendStatus(404);
    res.status(creating ? 201 : 200).json(result.rows[0]);
  };
  app.post("/api/dashboard/quota", saveQuota);
  app.put("/api/dashboard/quota", saveQuota);
}

module.exports = { registerDashboard };
