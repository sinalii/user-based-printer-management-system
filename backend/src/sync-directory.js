const path = require("node:path");
const { Client } = require("pg");

require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

async function syncDirectory(employees, connectionString = process.env.DATABASE_URL, computers, runId) {
  if (!Array.isArray(employees) || !employees.length ||
      employees.some((employee) => !employee.sAMAccountName?.trim())) {
    throw new Error("Expected a complete, non-empty directory snapshot with usernames.");
  }
  if (!Array.isArray(computers) || !computers.length ||
      computers.some((computer) => typeof computer.sAMAccountName !== "string" ||
        !/^[^\\\s]+\$$/.test(computer.sAMAccountName.trim()))) {
    throw new Error("Expected a complete, non-empty snapshot of AD computer accounts.");
  }
  const inventory = computers.map((computer) => ({
    computerName: computer.sAMAccountName.trim().slice(0, -1),
    department: computer.department,
    site: computer.site,
  }));
  if (new Set(inventory.map(({ computerName }) => computerName.toLowerCase())).size !== inventory.length) {
    throw new Error("The AD computer snapshot contains duplicate PC names.");
  }

  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    return await applySnapshot(client, employees, inventory, runId, true);
  } finally {
    await client.end();
  }
}

async function applySnapshot(client, employees, inventory, runId, additionsOnly = false) {
  await client.query("BEGIN");
  try {
    await client.query('LOCK TABLE "EmployeePcAssignment", "EmployeeOnboardingCode" IN SHARE ROW EXCLUSIVE MODE');
    await client.query(
      `CREATE TEMP TABLE next_pc_assignments ON COMMIT DROP AS
       WITH raw AS (
         SELECT lower(trim("sAMAccountName")) AS username,
                lower(nullif(trim(mail), '')) AS email, site, nullif(trim(department), '') AS department
         FROM jsonb_to_recordset($1::jsonb) AS e("sAMAccountName" text, mail text, department text, site text)
       ), employees AS (
         SELECT username, department, site,
           CASE WHEN count(*) OVER (PARTITION BY email)=1 THEN email END AS email
         FROM raw
       ), names AS (
         SELECT "computerName", site, nullif(trim(department), '') AS department,
                lower(substring(upper("computerName") FROM '^[^-]+-(.+)-(?:L|LN|D|DN)$')) AS account_name
         FROM jsonb_to_recordset($2::jsonb) AS computer("computerName" text, department text, site text)
       ), ranked AS (
         SELECT c."computerName", c.site AS "computerSite", c.department AS "computerDepartment",
                e.*, dense_rank() OVER (
                  PARTITION BY c."computerName" ORDER BY (e.username = c.account_name) DESC
                ) AS rank
         FROM names c JOIN employees e ON e.username = c.account_name OR split_part(e.username, '.', 1) = c.account_name
       ), best AS (
         SELECT *, count(*) OVER (PARTITION BY "computerName") AS candidates FROM ranked WHERE rank = 1
       )
       SELECT b."computerName", b.username,
              CASE WHEN site.name IS NULL OR dept.label ~* '^(Avissawella|Thalawa|Thambuththegama|Imbulana|Ulapane)[.]'
                THEN dept.label ELSE site.name || '.' || dept.label END AS department,
              b.email
       FROM best b
       CROSS JOIN LATERAL (SELECT COALESCE(b.department, b."computerDepartment") AS label) dept
       LEFT JOIN "Site" site ON lower(site.name)=lower(COALESCE(b.site, b."computerSite"))
       WHERE candidates = 1 AND b.email IS NOT NULL`,
      [JSON.stringify(employees), JSON.stringify(inventory)],
    );
    const { inserted, updated, deactivated, mapped } = additionsOnly
      ? await addEmployees(client, employees)
      : await reconcileEmployees(client);
    if (runId) {
      await client.query(
        `UPDATE "DirectorySyncRun" SET status = 'succeeded', "finishedAt" = now(),
         "newEmployees" = $2, "updatedEmployees" = $3, "deactivatedEmployees" = $4, "computerCount" = $5
         WHERE id = $1`,
        [runId, inserted, updated, deactivated, inventory.length],
      );
    }
    await client.query("COMMIT");
    return { total: employees.length, mapped, inserted, updated, deactivated };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}


async function addEmployees(client, employees) {
  const { rows } = await client.query(`
    WITH candidates AS (
      SELECT lower(trim("sAMAccountName")) AS username, lower(trim(mail)) AS email,
             count(*) OVER (PARTITION BY lower(trim(mail))) AS owners
      FROM jsonb_to_recordset($1::jsonb) AS e("sAMAccountName" text, mail text)
    )
    INSERT INTO "Employee" (username,email)
    SELECT username,email FROM candidates WHERE owners=1 AND email <> ''
    ON CONFLICT DO NOTHING RETURNING username`, [JSON.stringify(employees)]);
  const assignments = await client.query(`
    INSERT INTO "EmployeePcAssignment" ("computerName", department, email)
    SELECT n."computerName", n.department, n.email FROM next_pc_assignments n
    JOIN "Employee" e USING (username,email)
    WHERE NOT EXISTS (SELECT FROM "EmployeePcAssignment" a
                      WHERE lower(a."computerName")=lower(n."computerName"))
    ON CONFLICT DO NOTHING RETURNING email`);
  return { inserted: rows.length, updated: 0, deactivated: 0,
    mapped: new Set(assignments.rows.map(row => row.email)).size };
}

async function reconcileEmployees(client) {
    const { rows: [{ inserted, updated, deactivated, mapped }] } = await client.query(
      `WITH previous AS (
         SELECT e.username, a."computerName", a.department, a.email
         FROM "EmployeePcAssignment" a JOIN "Employee" e USING (email)
       ), incoming AS (SELECT DISTINCT username FROM next_pc_assignments),
       changes AS (
         (SELECT * FROM previous EXCEPT SELECT username,"computerName",department,email FROM next_pc_assignments)
         UNION ALL
         (SELECT username,"computerName",department,email FROM next_pc_assignments EXCEPT SELECT * FROM previous)
       )
       SELECT
         (SELECT count(*) FROM incoming i WHERE NOT EXISTS (SELECT FROM "Employee" e WHERE e.username=i.username))::int AS inserted,
         (SELECT count(DISTINCT username) FROM changes JOIN incoming USING(username) JOIN "Employee" USING(username))::int AS updated,
         (SELECT count(*) FROM "Employee" e WHERE NOT EXISTS (SELECT FROM incoming i WHERE i.username=e.username))::int AS deactivated,
         (SELECT count(DISTINCT n.username) FROM next_pc_assignments n
            WHERE EXISTS (SELECT FROM "DepartmentLookup" d WHERE lower(trim(d.name))=lower(trim(n.department))))::int AS mapped`,
    );
    // Only migrate an existing portal identity when its previous address also matches.
    // Clear all changing addresses in this transaction first so swaps remain unique.
    await client.query(`CREATE TEMP TABLE changed_accounts ON COMMIT DROP AS
      SELECT u.id, n.email FROM "Employee" e
      JOIN (SELECT DISTINCT username,email FROM next_pc_assignments) n USING (username)
      JOIN "User" u ON u."printUsername"=e.username AND u."workEmail"=e.email
      WHERE n.email<>e.email FOR UPDATE OF u`);
    await client.query(`UPDATE "User" SET "workEmail"=NULL WHERE id IN (SELECT id FROM changed_accounts)`);
    await client.query(`UPDATE "User" u SET "workEmail"=c.email FROM changed_accounts c WHERE u.id=c.id`);
    await client.query(`DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM changed_accounts)`);
    await client.query('DELETE FROM "EmployeePcAssignment"');
    // Deleting changed pairs invalidates their verification codes before any address is reused.
    await client.query(`DELETE FROM "Employee" e WHERE NOT EXISTS (
      SELECT FROM next_pc_assignments n WHERE n.username=e.username AND n.email=e.email)`);
    await client.query(`INSERT INTO "Employee" (username,email)
      SELECT DISTINCT username,email FROM next_pc_assignments
      ON CONFLICT (email) DO NOTHING`);
    await client.query(`INSERT INTO "EmployeePcAssignment" ("computerName", department, email)
      SELECT "computerName", department, email FROM next_pc_assignments`);
    return { inserted, updated, deactivated, mapped };
}

module.exports = { syncDirectory, applySnapshot };
