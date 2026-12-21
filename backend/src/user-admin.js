const labels = require("./permission-labels.json");
const { roleIds, roleForId, roleSql, permissionSql } = require("./roles");
const { randomBytes } = require("node:crypto");
const { has } = require("./access-control");
const { passwordHash, validPassword } = require("./dashboard-auth");
const { pendingPassword } = require("./employee-onboarding");

const editableRoles = ["manager", "employee", "executive"];
const editableRoleIds = editableRoles.map(role => roleIds[role]);
const validId = (id) => Number.isInteger(id) && id > 0 && id <= 2147483647;
const requirePermission = (permission) => (_req, res, next) => {
  if (!has(res.locals.dashboardUser, permission)) return res.sendStatus(403);
  next();
};
const requireAny = (...permissions) => (_req, res, next) => {
  if (!permissions.some((permission) => has(res.locals.dashboardUser, permission))) return res.sendStatus(403);
  next();
};

async function transaction(pool, operation) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function registerUserAdmin(router, pool) {
  router.get("/users", requireAny("users.view", "users.create", "users.update", "users.deactivate"), async (_req, res) => {
    const actor = res.locals.dashboardUser;
    const [accounts, identities] = await Promise.all([
      ["users.view", "users.update", "users.deactivate"].some((permission) => has(actor, permission))
        ? pool.query(`SELECT u.id, u."printUsername" AS username, u."accountEnabled", u."workEmail", u."printUsername",
        (u."mustChangePassword" OR u."passwordHash" IN ('disabled', 'rejected-signup', 'employee-otp-pending')) AS "needsTemporaryPassword",
        (u."passwordHash" = 'employee-otp-pending') AS "needsEmployeeVerification",
        u."isSignupPending",
        u."departmentId",
        u."displayName", u."employeeId", u."workEmail" AS email, (e.email IS NOT NULL) AS "rosterActive", CASE WHEN r.id = ${roleIds.manager} THEN assigned.name ELSE COALESCE(home.name, assigned.name) END AS department,
        r.id AS "roleId", ${roleSql} AS role, CASE WHEN r.id IS NULL THEN ARRAY[]::text[] ELSE ARRAY[${roleSql}] END AS roles
        FROM "User" u LEFT JOIN "Role" r ON r.id = u."roleId"
        LEFT JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"
        LEFT JOIN "SiteDepartment" home ON home.id = e."departmentId"
        LEFT JOIN "SiteDepartment" assigned ON assigned.id = u."departmentId"
        ORDER BY u."printUsername", u.id`) : { rows: [] },
      has(actor, "users.create") && has(actor, "roles.assign") ? pool.query(`SELECT e.username, e.email FROM "EmployeePrintRoster" e
        WHERE e.email IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM "User" u WHERE lower(u."printUsername") = e.username OR u."workEmail" = e.email
        ) ORDER BY e.username`) : { rows: [] },
    ]);
    res.json({ accounts: accounts.rows, identities: identities.rows });
  });

  router.get("/roles", requireAny("roles.view", "roles.assign", "permissions.manage"), async (_req, res) => {
    const [roles, permissions] = await Promise.all([
      pool.query(`SELECT r.id, r.name, ${roleSql} AS role,
        (SELECT count(*)::int FROM "User" u WHERE u."roleId" = r.id) AS "accountCount",
        ARRAY(SELECT p.permission FROM "Permission" p WHERE ${permissionSql} ORDER BY p.permission) AS permissions
        FROM "Role" r ORDER BY r.id`),
      pool.query('SELECT permission AS code FROM "Permission" ORDER BY permission'),
    ]);
    const actor = res.locals.dashboardUser;
    const roleOptions = Object.fromEntries(editableRoleIds.filter(id => id !== (actor.roleId ?? roleIds[actor.role]))
      .map(id => [id, permissions.rows.filter((permission) =>
        actor.role === "admin" || has(actor, permission.code)).map((permission) => permission.code)]));
    const catalog = permissions.rows.map(({ code }) => ({
      code, ...(Object.hasOwn(labels, code) ? labels[code] : { description: code, module: "Other", accessType: "custom" }),
    })).sort((a, b) => a.module.localeCompare(b.module) || a.code.localeCompare(b.code));
    res.json({ roles: roles.rows, permissions: catalog, roleOptions });
  });

  async function saveUser(req, res, creating) {
    const actor = res.locals.dashboardUser;
    const id = Number(req.params.id);
    const { rosterUsername, role: selectedRole, roles, departmentId: selectedDepartment, departmentIds, enabled, fallbackDepartmentId = null } = req.body ?? {};
    const accountEnabled = req.body?.accountEnabled ?? enabled;
    const canDeactivate = has(actor, "users.deactivate");
    const validRoles = actor.role === "admin" ? ["admin", ...editableRoles] : editableRoles;
    const role = req.body?.roleId !== undefined ? roleForId(req.body.roleId) : selectedRole ?? (Array.isArray(roles) && roles.length === 1 ? roles[0] : null);
    const departmentId = selectedDepartment === undefined
      ? (role === "manager" ? departmentIds?.[0] ?? null : fallbackDepartmentId)
      : selectedDepartment;
    if (role === "admin" && departmentId !== null) {
      return res.status(400).json({ error: "Administrator accounts cannot be assigned a department." });
    }
    if ((!creating && (!validId(id) || id === actor.id)) ||
        (creating && (typeof rosterUsername !== "string" || !rosterUsername.trim() || rosterUsername.length > 128)) ||
        !validRoles.includes(role) || (selectedRole !== undefined && role !== selectedRole) || (roles !== undefined && (!Array.isArray(roles) || roles.length !== 1 || roles[0] !== role)) ||
        (departmentIds !== undefined && (!Array.isArray(departmentIds) || departmentIds.length > 1)) ||
        (departmentId !== null && !validId(departmentId)) ||
        (role === "manager" && departmentId === null) || typeof accountEnabled !== "boolean") {
      return res.status(400).json({ error: "Select one role and exactly one department for a manager." });
    }
    const { employeeId, displayName } = req.body;
    if (employeeId !== undefined || displayName !== undefined) {
      if (actor.role !== "admin") return res.sendStatus(403);
      if ([employeeId, displayName].some(value => value !== undefined &&
          (typeof value !== "string" || value.length > 128))) {
        return res.status(400).json({ error: "Name and employee ID must be at most 128 characters." });
      }
    }
    const employeeOnly = role === "employee";
    const issuePassword = creating && ["executive", "manager"].includes(role);
    if ((creating && role === "admin") || (issuePassword && actor.role !== "admin")) {
      return res.sendStatus(403);
    }
    const chosenPassword = req.body.temporaryPassword;
    if (chosenPassword !== undefined && (actor.role !== "admin" || role !== "executive" ||
        !validPassword(chosenPassword) || !chosenPassword.trim())) {
      return res.status(400).json({ error: "Use 8 to 64 characters for an executive's temporary password." });
    }
    try {
      const saved = await transaction(pool, async (client) => {
        if (actor.role !== "admin") {
          const { rowCount: restricted } = await client.query(
            `SELECT 1 FROM "Role" r LEFT JOIN "Permission" p ON ${permissionSql}
             WHERE (r.id = $1 OR r.id = (SELECT "roleId" FROM "User" WHERE id = $2))
               AND (r.id = ${roleIds.admin} OR p.permission <> ALL($3::text[])) LIMIT 1`,
            [roleIds[role], creating ? null : id, actor.permissions],
          );
          if (restricted) return "forbidden";
        }
        if (!creating && !accountEnabled && !canDeactivate) {
          const current = await client.query('SELECT "accountEnabled" FROM "User" WHERE id = $1 AND "workEmail" IS NOT NULL FOR UPDATE', [id]);
          if (current.rows[0]?.accountEnabled) return "forbidden";
        }
        if (departmentId !== null && !(await client.query('SELECT id FROM "Department" WHERE id = $1', [departmentId])).rowCount) {
          return false;
        }
        const { rows: [selected] } = await client.query('SELECT id FROM "Role" WHERE id = $1', [roleIds[role]]);
        if (!selected) return false;
        let promote = false;
        let adminChange;
        if (!creating) {
          const { rows: [current] } = await client.query(
            `SELECT u."roleId", u."accountEnabled", u."workEmail",
               (u."passwordHash" LIKE 'scrypt:%' AND NOT u."mustChangePassword" AND EXISTS (
                 SELECT FROM "EmployeePrintRoster" e
                 WHERE e.username = u."printUsername" AND e.email = u."workEmail"
               )) AS ready
             FROM "User" u WHERE u.id = $1 AND u."workEmail" IS NOT NULL
               AND u."isSignupPending" = false FOR UPDATE`, [id]);
          if (!current) return false;
          const wasAdmin = current.roleId === roleIds.admin;
          if (wasAdmin || role === "admin") {
            if (actor.role !== "admin") return "forbidden";
            if (!wasAdmin) {
              if (!current.ready || !current.accountEnabled || !accountEnabled || !current.roleId) return "notReady";
              adminChange = "grant";
            } else if (role !== "admin") adminChange = "revoke";
          }
          if (req.body.adminChange !== adminChange) return "confirmAdmin";
          if (role === "executive") {
            promote = current.roleId !== selected.id;
            if (promote && actor.role !== "admin") return "forbidden";
            if (!promote && chosenPassword !== undefined) return "alreadyExecutive";
          }
        }
        const temporaryPassword = issuePassword || promote
          ? chosenPassword ?? randomBytes(24).toString("base64url") : null;
        const encrypted = temporaryPassword ? await passwordHash(temporaryPassword) : pendingPassword;
        const result = creating ? await client.query(
          `INSERT INTO "User" ("passwordHash", "workEmail", "printUsername", "accountEnabled", "departmentId", "mustChangePassword", "roleId")
           SELECT $4, e.email, e.username, $2, $3, $5, $6
           FROM "EmployeePrintRoster" e WHERE e.username = $1 AND e.email IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "User" u WHERE lower(u."printUsername") = e.username)
           ON CONFLICT DO NOTHING RETURNING id, "workEmail"`,
          [rosterUsername.trim().toLowerCase(), accountEnabled, departmentId, encrypted, Boolean(temporaryPassword), selected.id],
        ) : await client.query(
          `UPDATE "User" SET "accountEnabled" = $2, "departmentId" = $3, "roleId" = $6,
             "passwordHash" = CASE WHEN $8::text IS NOT NULL THEN $8
                               WHEN $5 AND ("mustChangePassword" OR "passwordHash" IN ('disabled', 'rejected-signup'))
                               THEN 'employee-otp-pending' ELSE "passwordHash" END,
             "mustChangePassword" = CASE WHEN $8::text IS NOT NULL THEN true WHEN $5 THEN false ELSE "mustChangePassword" END,
             "requestedDepartmentId" = CASE WHEN $2 AND NOT $4::boolean THEN "requestedDepartmentId" END
           WHERE id = $1 AND "workEmail" IS NOT NULL AND "isSignupPending" = false
             AND ($7::boolean OR "roleId" IS DISTINCT FROM ${roleIds.admin}) RETURNING id, "workEmail"`,
          [id, accountEnabled, departmentId, role !== "employee", employeeOnly, selected.id, actor.role === "admin",
            promote ? encrypted : null],
        );
        if (!result.rowCount) return false;
        const userId = result.rows[0].id;
        if (adminChange) {
          await client.query('INSERT INTO "AdminAudit" (action, subject) VALUES ($1, $2)', [
            adminChange === "grant" ? "Administrator access granted" : "Administrator access revoked",
            result.rows[0].workEmail + " (user " + userId + ") by " + actor.username + " (user " + actor.id + ")",
          ]);
        }
        if (employeeId !== undefined || displayName !== undefined) {
          await client.query(
            `UPDATE "User" SET "employeeId" = CASE WHEN $2::text IS NULL THEN "employeeId" ELSE nullif($2, '') END,
               "displayName" = CASE WHEN $3::text IS NULL THEN "displayName" ELSE nullif($3, '') END
             WHERE id = $1`, [userId, employeeId?.trim(), displayName?.trim()],
          );
        }
        await client.query('DELETE FROM "DashboardSession" WHERE "userId" = $1', [userId]);
        return { ...result.rows[0], temporaryPassword };
      });
      if (saved === "forbidden") return res.sendStatus(403);
      if (saved === "notReady") return res.status(409).json({
        error: "Administrator access requires an active roster account with a verified login and no pending password change.",
      });
      if (saved === "confirmAdmin") return res.status(409).json({
        error: "Check the current role and confirm the administrator access change.",
      });
      if (saved === "alreadyExecutive") return res.status(409).json({ error: "This user is already an executive. Use Reset password in Users & Access." });
      if (!saved) return res.status(409).json({ error: "The workstation roster entry, portal account, or department is unavailable." });
      if (creating || saved.temporaryPassword) return res.status(creating ? 201 : 200).json({
        id: saved.id, email: saved.workEmail, temporaryPassword: saved.temporaryPassword, employeeVerification: employeeOnly,
      });
      res.sendStatus(204);
    } catch (error) {
      if (error.constraint === "User_employeeId_key") {
        return res.status(409).json({ error: "This employee ID is already assigned." });
      }
      if (!["23503", "23505"].includes(error.code)) throw error;
      res.status(409).json({ error: "The requested account or department changed. Reload and try again." });
    }
  }

  router.post("/users", requirePermission("users.create"), requirePermission("roles.assign"), (req, res) => saveUser(req, res, true));
  router.put("/users/:id", requirePermission("users.update"), requirePermission("roles.assign"), (req, res) => saveUser(req, res, false));

  router.patch("/users/:id/department", requirePermission("users.update"), async (req, res) => {
    const id = Number(req.params.id);
    const { departmentId } = req.body ?? {};
    const actor = res.locals.dashboardUser;
    if (!validId(id) || !validId(departmentId))
      return res.status(400).json({ error: "Select a valid department." });
    if (actor.role !== "admin" && actor.id === id) return res.sendStatus(403);

    const { rowCount } = await pool.query(
      `WITH assigned AS (
        UPDATE "User" u SET "departmentId" = d.id
        FROM "Department" d
        WHERE u.id = $1 AND d.id = $2 AND u."departmentId" IS NULL
          AND u."roleId" IS DISTINCT FROM ${roleIds.admin}
          AND ($3::boolean OR NOT EXISTS (
            SELECT 1 FROM "Role" r WHERE r.id = u."roleId"
            AND r.id = ${roleIds.manager} AND NOT $4::boolean
          ))
          AND (u."roleId" = ${roleIds.manager} OR NOT EXISTS (
            SELECT 1 FROM "EmployeePrintRoster" r
            WHERE r.username = u."printUsername" AND r.email = u."workEmail" AND r."departmentId" IS NOT NULL
          ))
        RETURNING u."printUsername", d.name
      )
      INSERT INTO "AdminAudit" (action, subject)
      SELECT 'Assigned local department', "printUsername" || ' → ' || name FROM assigned`,
      [id, departmentId, actor.role === "admin", has(actor, "roles.assign")],
    );
    if (!rowCount) return res.status(409).json({ error: "The account or department is unavailable, or the account already has a department." });
    res.sendStatus(204);
  });

  router.patch("/users/:id/activate", requirePermission("users.update"), async (req, res) => {
    const actor = res.locals.dashboardUser;
    if (actor.role !== "admin") return res.sendStatus(403);
    const id = Number(req.params.id);
    if (!validId(id) || id === actor.id) return res.sendStatus(400);
    const result = await pool.query(
      `UPDATE "User" u SET "accountEnabled" = true
       WHERE u.id = $1 AND NOT u."accountEnabled" AND u."isSignupPending" = false
         AND EXISTS (SELECT 1 FROM "EmployeePrintRoster" e
                     WHERE e.username = u."printUsername" AND e.email = u."workEmail")`, [id]);
    if (!result.rowCount) return res.status(409).json({ error: "Check the account status and work PC assignment before activating." });
    res.sendStatus(204);
  });

  router.patch("/users/:id/deactivate", requirePermission("users.deactivate"), async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id) || id === res.locals.dashboardUser.id) return res.sendStatus(400);
    const result = await pool.query(
      `WITH changed AS (
         UPDATE "User" SET "accountEnabled" = false
         WHERE id = $1 AND "workEmail" IS NOT NULL AND "isSignupPending" = false
           AND ($2::boolean OR "roleId" IS DISTINCT FROM ${roleIds.admin}) RETURNING id
       ), revoked AS (
         DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM changed)
       ) SELECT id FROM changed`, [id, res.locals.dashboardUser.role === "admin"],
    );
    res.sendStatus(result.rowCount ? 204 : 404);
  });

  router.post("/users/:id/temporary-password", requirePermission("users.update"), requirePermission("roles.assign"), async (req, res) => {
    if (res.locals.dashboardUser.role !== "admin") return res.sendStatus(403);
    const id = Number(req.params.id);
    if (!validId(id) || id === res.locals.dashboardUser.id) return res.sendStatus(400);
    const temporaryPassword = req.body?.temporaryPassword ?? randomBytes(24).toString("base64url");
    if (!validPassword(temporaryPassword) || !temporaryPassword.trim()) {
      return res.status(400).json({ error: "Enter a temporary password of 8 to 64 characters." });
    }
    const { rows: [user] } = await pool.query(
      `WITH issued AS (
         UPDATE "User" u SET "passwordHash" = $2, "mustChangePassword" = true
         WHERE u.id = $1 AND u."accountEnabled" AND u."isSignupPending" = false
           AND EXISTS (SELECT 1 FROM "Role" r WHERE r.id = u."roleId"
             AND (r.id = ${roleIds.executive} OR (r.id = ${roleIds.manager} AND
               (u."mustChangePassword" OR u."passwordHash" IN ('disabled', 'rejected-signup', 'employee-otp-pending')))))
           AND EXISTS (SELECT 1 FROM "EmployeePrintRoster" r WHERE r.username = u."printUsername" AND r.email = u."workEmail")
         RETURNING u.id, u."workEmail" AS email
       ), revoked AS (
         DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM issued)
       ), audited AS (
         INSERT INTO "AdminAudit" (action, subject) SELECT 'Temporary password issued', email FROM issued
       ) SELECT id, email FROM issued`, [id, await passwordHash(temporaryPassword)],
    );
    if (!user) return res.status(409).json({ error: "This account is unavailable for temporary password issuance." });
    res.json({ ...user, temporaryPassword });
  });

  router.put("/roles/:roleId/permissions", requirePermission("permissions.manage"), async (req, res) => {
    const roleId = Number(req.params.roleId);
    const actor = res.locals.dashboardUser;
    if (!editableRoleIds.includes(roleId) || roleId === (actor.roleId ?? roleIds[actor.role]))
      return res.status(400).json({ error: "Select an editable role." });
    const { rows: catalog } = await pool.query('SELECT permission AS code FROM "Permission"');
    const allowed = catalog.map(({ code }) => code).filter((permission) => actor.role === "admin" || has(actor, permission));
    const { permissions, previousPermissions } = req.body ?? {};
    if (!allowed || !Array.isArray(permissions) || permissions.length > allowed.length ||
        permissions.some((permission) => !allowed.includes(permission))) {
      return res.status(400).json({ error: "Select valid permissions for this role." });
    }
    const saved = await transaction(pool, async (client) => {
      const { rows: [role] } = await client.query('SELECT id FROM "Role" WHERE id = $1 FOR UPDATE', [roleId]);
      if (!role) return false;
      const column = roleForId(role.id);
      if (previousPermissions !== undefined) {
        const { rows } = await client.query(`SELECT permission AS code FROM "Permission" WHERE "${column}"`);
        if (!Array.isArray(previousPermissions) || previousPermissions.length !== rows.length ||
            rows.some(({ code }) => !previousPermissions.includes(code))) return false;
      }
      await client.query(`UPDATE "Permission" SET "${column}" = (permission = ANY($1::text[]))
        WHERE permission = ANY($2::text[]) AND "${column}" IS DISTINCT FROM (permission = ANY($1::text[]))`,
        [permissions, allowed]);
      return true;
    });
    if (!saved) return res.status(409).json({ error: "Permissions changed. Reload the page before editing this role." });
    res.sendStatus(204);
  });
}

module.exports = { registerUserAdmin, requirePermission };
