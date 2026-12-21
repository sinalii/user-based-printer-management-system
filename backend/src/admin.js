const { roleIds } = require("./roles");
const { renewQuotas } = require("./quota-renewal");
const { printHistory } = require("./print-history");
const { budgetQuotaSql } = require("./budget-quota");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const express = require("express");
const { registerUserAdmin, requirePermission } = require("./user-admin");
const { sendReport } = require("./reports");
const { has, departmentScope } = require("./access-control");
const { adminAnalytics, registerAdminAnalytics, printerDetails } = require("./admin-analytics");

const validId = (id) => Number.isInteger(id) && id > 0 && id <= 2147483647;
const validName = (name) => typeof name === "string" && !!name.trim() && name.trim().length <= 120;
const queueIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const listPolicies = 'SELECT id, name, "maxPages", decision, enabled FROM "PrintPolicy" ORDER BY name, id';

function registerAdmin(app, pool) {
  const router = express.Router();
  app.use("/api/dashboard/admin", router);
  registerUserAdmin(router, pool);
  registerAdminAnalytics(router, pool);

  router.get("/", async (req, res) => {
    const user = res.locals.dashboardUser;
    const empty = { rows: [] };
    const may = (...codes) => codes.some((code) => has(user, code));
    const allJobs = may("printjobs.view_all");
    const managePrinters = may("printers.manage");
    const printerInventory = managePrinters || (may("printers.view") && allJobs);
    const manageDepartments = may("departments.manage", "printers.manage", "quotas.manage", "users.create", "users.update", "managers.review");
    const [totals, printers, computers, managers, policies, audit, departments, analytics, sites] = await Promise.all([
      allJobs ? pool.query(`SELECT count(*) AS jobs, count(*) FILTER (WHERE decision = 'block') AS blocked,
        count(*) FILTER (WHERE decision = 'hold') AS held,
        COALESCE(sum("printedPages"), 0) AS pages FROM ${printHistory} j`) : empty,
      printerInventory ? pool.query(`SELECT q.id, q.name, q."departmentId",
        (SELECT count(*) FROM "WindowsAgent" a WHERE a."queueId" = q.id) AS agents,
        EXISTS (SELECT 1 FROM "WindowsAgent" a WHERE a."queueId" = q.id
          AND a."lastSeen" >= now() - interval '90 seconds' AND a."queueHealthy") AS healthy,
        count(j."jobId") AS jobs,
        COALESCE(sum(j."printedPages"), 0) AS pages,
        COALESCE(sum(j."printedPages") FILTER (WHERE (j."createdAt" AT TIME ZONE 'Asia/Colombo')::date BETWEEN
            (now() AT TIME ZONE 'Asia/Colombo')::date - 29 AND (now() AT TIME ZONE 'Asia/Colombo')::date), 0) AS "printedLast30",
        max(j."createdAt") AS "lastActivity"
        FROM "PrinterQueue" q LEFT JOIN ${printHistory} j ON $1::boolean AND j."queueId" = q.id
        WHERE ($2::int[] IS NULL OR q."departmentId" = ANY($2)) GROUP BY q.id ORDER BY q.name, q.id`,
        [allJobs, managePrinters ? null : departmentScope(user)]) : empty,
      may("printers.manage", "system.settings.manage") ? pool.query(`
        SELECT a."computerName", a.department, d.id AS "departmentId"
        FROM "EmployeePcAssignment" a LEFT JOIN "DepartmentLookup" d ON lower(btrim(d.name))=lower(btrim(a.department))
        ORDER BY a."computerName"`) : empty,
      may("users.view") && may("roles.assign") ? pool.query(`SELECT u.id, u."printUsername" AS username, u."departmentId", u."accountEnabled", u."accessRequestedAt",
        u."displayName", CASE WHEN u."workEmail" IS NOT NULL THEN e.email IS NOT NULL END AS "directoryActive", d.name AS department
        FROM "User" u
        JOIN "Role" r ON r.id = u."roleId" AND r.id = ${roleIds.manager}
        LEFT JOIN "SiteDepartment" d ON d.id = u."departmentId"
        LEFT JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"
        ORDER BY u."printUsername", u.id`) : empty,
      may("policies.view", "policies.manage") ? pool.query(listPolicies) : empty,
      may("audit.view") ? pool.query('SELECT id, action, subject, "createdAt" FROM "AdminAudit" ORDER BY id DESC LIMIT 100') : empty,
      may("departments.view") || manageDepartments ? pool.query(`SELECT d.id, d.name, d."localName", d."siteId", d.site,
        (SELECT count(*) FROM "PrinterQueue" q WHERE q."departmentId" = d.id) AS printers,
        (SELECT count(*) FROM "EmployeePrintRoster" e
         LEFT JOIN "User" u ON u."printUsername" = e.username AND u."workEmail" = e.email
         WHERE COALESCE(e."departmentId", u."departmentId") = d.id) AS employees,
        (SELECT count(*) FROM "User" u
         JOIN "Role" r ON r.id = u."roleId" AND r.id = ${roleIds.manager}
         WHERE u."departmentId" = d.id) AS managers
        FROM "SiteDepartment" d WHERE ($1::int[] IS NULL OR d.id = ANY($1)) ORDER BY d.name, d.id`,
        [manageDepartments ? null : departmentScope(user)]) : empty,
      adminAnalytics(pool, user),
      may("departments.manage", "printers.manage") ? pool.query('SELECT id, name FROM "Site" ORDER BY id') : empty,
    ]);
    res.json({
      totals: totals.rows[0] ?? { jobs: 0, blocked: 0, held: 0, pages: 0 }, printers: printers.rows, computers: computers.rows, managers: managers.rows,
      policies: policies.rows, audit: audit.rows, sites: sites.rows, departments: departments.rows, analytics,
      settings: {
        secureCookies: Boolean(req.secure || process.env.DASHBOARD_SECURE_COOKIE === "true"),
      },
    });
  });

  router.get("/policies", requirePermission("policies.view"), async (_req, res) => {
    const { rows } = await pool.query(listPolicies);
    res.json(rows);
  });

  router.patch("/departments/:id", requirePermission("departments.manage"), async (req, res) => {
    const id = Number(req.params.id);
    const { name } = req.body ?? {};
    if (!validId(id) || !validName(name)) return res.status(400).json({ error: "Enter a department name." });
    try {
      const { rowCount } = await pool.query(`UPDATE "Department" d SET name = $2
        WHERE d.id = $1`, [id, name.trim()]);
      if (!rowCount) return res.status(409).json({ error: "This department is unavailable or the name already exists." });
      res.sendStatus(204);
    } catch (error) {
      if (error.constraint === "Department_local_name") return res.status(400).json({ error: "Enter just the department name, without the site prefix." });
      if (error.code !== "23505") throw error;
      res.status(409).json({ error: "A department with this name already exists." });
    }
  });

  router.post("/departments", requirePermission("departments.manage"), async (req, res) => {
    const { name, siteId } = req.body ?? {};
    if (!validId(siteId)) return res.status(400).json({ error: "Choose a site." });
    if (!validName(name)) return res.status(400).json({ error: "Enter a department name." });
    try {
      await pool.query('INSERT INTO "Department" ("siteId", name) VALUES ($1, $2)', [siteId, name.trim()]);
    } catch (error) {
      if (error.constraint === "Department_local_name") return res.status(400).json({ error: "Enter just the department name, without the site prefix." });
      if (error.code === "23503") return res.status(400).json({ error: "Choose a valid site." });
      if (error.code === "23505") return res.status(409).json({ error: "This department already exists at this site." });
      throw error;
    }
    res.sendStatus(201);
  });

  router.post("/printers", requirePermission("printers.manage"), async (req, res) => {
    const { id, name, siteId, departmentId } = req.body ?? {};
    const details = printerDetails(req.body ?? {});
    if (typeof id !== "string" || !queueIdPattern.test(id) || !validName(name)) {
      return res.status(400).json({ error: "Enter a queue ID and printer name. Use letters, digits, hyphens, or underscores for the ID." });
    }
    if (!validId(siteId) || !validId(departmentId))
      return res.status(400).json({ error: "Choose a site and department." });
    if (!details) return res.status(400).json({ error: "Enter a valid Windows queue name." });
    const { rowCount } = await pool.query(`INSERT INTO "PrinterQueue" (id, name, "departmentId",
      "windowsQueue")
      SELECT $1, $2, $3::int, $4
      WHERE EXISTS (SELECT 1 FROM "Department" WHERE id = $3 AND "siteId" = $5)
      ON CONFLICT (id) DO NOTHING`, [id, name.trim(), departmentId, details.windowsQueue, siteId]);
    if (!rowCount) return res.status(409).json({ error: "This printer queue ID already exists or the department is unavailable." });
    res.status(201).json({ id });
  });

  router.post("/printers/registration", requirePermission("printers.manage"), requirePermission("agents.manage"), async (req, res) => {
    const { name, siteId, departmentId, computerName, agentId, windowsQueue } = req.body ?? {};
    const details = printerDetails({ windowsQueue });
    if (!validName(name) || !validId(siteId) || !validId(departmentId) || typeof computerName !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(computerName.trim()) ||
        typeof agentId !== "string" || !queueIdPattern.test(agentId.trim()) ||
        !details?.windowsQueue) {
      return res.status(400).json({ error: "Enter a printer name, site, department, Windows host name, agent ID, and local Windows queue name." });
    }
    const host = computerName.trim();
    const registeredAgentId = agentId.trim();
    const queueId = randomUUID();
    const agentToken = randomBytes(32).toString("hex");
    const agentHash = createHash("sha256").update(agentToken).digest("hex");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)), hashtext(lower($2)))", [host, details.windowsQueue]);
      const existing = await client.query(
        `SELECT 1 FROM "WindowsAgent" a JOIN "PrinterQueue" q ON q.id = a."queueId"
         WHERE lower(a."computerName") = lower($1) AND lower(q."windowsQueue") = lower($2)`,
        [host, details.windowsQueue],
      );
      if (existing.rowCount) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This Windows queue is already registered on the selected host PC." });
      }
      const printer = await client.query(
        `INSERT INTO "PrinterQueue" (id, name, "departmentId", "windowsQueue")
         SELECT $1, $2, id, $4 FROM "Department" WHERE id = $3 AND "siteId" = $5`,
        [queueId, name.trim(), departmentId, details.windowsQueue, siteId],
      );
      if (!printer.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "The selected department is unavailable." });
      }
      await client.query(
        `INSERT INTO "WindowsAgent" (id, "computerName", "queueId", "tokenHash") VALUES ($1, $2, $3, $4)`,
        [registeredAgentId, host, queueId, agentHash],
      );
      await client.query("COMMIT");
      res.set("Cache-Control", "no-store").status(201).json({ queueId, agentId: registeredAgentId, agentToken });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505" && error.constraint === "WindowsAgent_pkey")
        return res.status(409).json({ error: "This agent ID is already registered. Choose a new ID for this queue." });
      throw error;
    } finally {
      client.release();
    }
  });

  router.put("/printers/:id/department", requirePermission("printers.manage"), async (req, res) => {
    const { siteId, departmentId } = req.body ?? {};
    if (!validId(siteId) || !validId(departmentId))
      return res.status(400).json({ error: "Choose a site and department." });
    const { rowCount } = await pool.query(
      `UPDATE "PrinterQueue" SET "departmentId" = $2::int
       WHERE id = $1 AND EXISTS (SELECT 1 FROM "Department" WHERE id = $2 AND "siteId" = $3)`,
      [req.params.id, departmentId, siteId],
    );
    if (!rowCount) return res.status(404).json({ error: "The printer or department is unavailable." });
    res.sendStatus(204);
  });

  router.patch("/printers/:id", requirePermission("printers.manage"), async (req, res) => {
    const { name } = req.body ?? {};
    if (!validName(name)) return res.status(400).json({ error: "Enter a printer name." });
    const { rowCount } = await pool.query('UPDATE "PrinterQueue" SET name = $2 WHERE id = $1', [req.params.id, name.trim()]);
    if (!rowCount) return res.sendStatus(404);
    res.sendStatus(204);
  });

  router.post("/policies", requirePermission("policies.manage"), async (req, res) => {
    const { name, maxPages, decision } = req.body ?? {};
    if (!validName(name) || !validId(maxPages) || !["block", "hold"].includes(decision)) {
      return res.status(400).json({ error: "Enter a policy name, a positive page limit, and an outcome." });
    }
    const { rowCount } = await pool.query(`INSERT INTO "PrintPolicy" (name, "maxPages", decision)
      VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING`, [name.trim(), maxPages, decision]);
    if (!rowCount) return res.status(409).json({ error: "A policy with this name already exists." });
    res.sendStatus(201);
  });

  router.patch("/policies/:id", requirePermission("policies.manage"), async (req, res) => {
    const id = Number(req.params.id);
    const { enabled } = req.body ?? {};
    if (!validId(id) || typeof enabled !== "boolean") return res.sendStatus(400);
    const { rowCount } = await pool.query('UPDATE "PrintPolicy" SET enabled = $2 WHERE id = $1', [id, enabled]);
    if (!rowCount) return res.sendStatus(404);
    res.sendStatus(204);
  });

  router.put("/managers/:id", requirePermission("roles.assign"), async (req, res) => {
    const id = Number(req.params.id);
    const { departmentId, enabled } = req.body ?? {};
    const accountEnabled = req.body?.accountEnabled ?? enabled;
    if (!validId(id) || !validId(departmentId) || typeof accountEnabled !== "boolean") return res.sendStatus(400);
    const { rowCount } = await pool.query(`WITH changed AS (
        UPDATE "User" u SET "departmentId" = d.id, "accountEnabled" = $3
        FROM "Department" d WHERE u.id = $1 AND d.id = $2 AND u.id <> $4
          AND ($3 OR NOT u."accountEnabled" OR $5::boolean)
          AND u."roleId" = ${roleIds.manager}
        RETURNING u.id
      ), revoked AS (
        DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM changed)
      ) SELECT id FROM changed`, [id, departmentId, accountEnabled, res.locals.dashboardUser.id, has(res.locals.dashboardUser, "users.deactivate")]);
    if (!rowCount) return res.status(404).json({ error: "The manager or department could not be found." });
    res.sendStatus(204);
  });

  const reports = {
    printers: `SELECT q.id AS queue_id, q.name AS printer, count(j."jobId") AS jobs,
      COALESCE(sum(j."printedPages"), 0) AS printed_pages
      FROM "PrinterQueue" q LEFT JOIN ${printHistory} j ON j."queueId" = q.id GROUP BY q.id ORDER BY q.name, q.id`,
    users: `SELECT owner AS username, "employeeName" AS employee, "departmentName" AS department, decision,
      count(*) AS jobs, COALESCE(sum("printedPages"), 0) AS printed_pages FROM ${printHistory} decisions
      GROUP BY owner, "employeeName", "departmentName", decision ORDER BY owner, department, decision`,
    quotas: budgetQuotaSql,
    audit: 'SELECT id, "createdAt" AS time, action, subject FROM "AdminAudit" ORDER BY id DESC',
  };
  router.get("/reports/:kind", async (req, res) => {
    const { kind } = req.params;
    const user = res.locals.dashboardUser;
    if (!Object.hasOwn(reports, kind)) return res.sendStatus(404);
    if (kind === "audit") {
      if (!has(user, "audit.export")) return res.sendStatus(403);
    } else if (!has(user, "reports.export") || !has(user, "reports.view_all") ||
               (kind === "quotas" && (!has(user, "quotas.view") || !has(user, "quotas.history.view")))) {
      return res.sendStatus(403);
    }
    if (kind === "quotas") await renewQuotas(pool);
    return sendReport(res, kind, await pool.query(reports[kind]), req.query.format);
  });
}

module.exports = { registerAdmin };
