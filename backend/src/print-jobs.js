const { expiresAt } = require("./print-retention");
const { reserve, outcome } = require("./quota-accounting");

async function decideJob(client, queueId, { jobId, owner, pages, sourceComputerName = null, documentName = null, reconsiderHold = false, unsupportedFormat = false }, now = new Date()) {
  // After cleanup a retried Windows decision must not reserve quota again.
  const ticks = /-[0-9]+-([0-9]{18,19})$/.exec(jobId)?.[1];
  if (ticks) {
    const submitted = new Date(Number((BigInt(ticks) - 621355968000000000n) / 10000n));
    const { rows: [age] } = await client.query(
      `SELECT ${expiresAt('$1::timestamptz')} <= $2::timestamptz AS expired`, [submitted, now]);
    if (age.expired) return { decision: "block", reason: "job_expired" };
  }
  // Serialize retries of this job while allowing unrelated jobs to proceed.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [queueId, jobId]);
  const existing = await client.query(
    'SELECT * FROM "PrintJob" WHERE "queueId" = $1 AND "jobId" = $2 FOR UPDATE',
    [queueId, jobId],
  );
  const originalPC = existing.rows[0]?.sourceComputerName;
  if (originalPC && sourceComputerName &&
      originalPC.toLowerCase().replace(/^\\\\/, "") !== sourceComputerName.toLowerCase().replace(/^\\\\/, "")) return null;
  if (existing.rows[0]?.decision) {
    const job = existing.rows[0];
    if (job.reason === "job_cancelled") return { decision: "block", reason: "job_cancelled" };
    if (job.owner !== owner || job.documentName !== documentName) return null;
    if (reconsiderHold && job.decision === "hold") {
      if (job.pages !== null && job.pages !== pages) return null;
    } else {
      if (job.pages !== pages) return null;
      if (job.decision !== "allow") return job;
    }
  }

  if (!existing.rows[0]?.decision) {
    if (existing.rows[0]?.printedPages != null)
      return { decision: "block", reason: "job_already_accounted" };
    if (existing.rows[0]?.status && outcome(existing.rows[0].status) === "cancelled")
      return { decision: "block", reason: "job_cancelled" };
  }

  const account = owner.trim().toLowerCase().replace(/^guston0?\\/, "");
  const host = sourceComputerName?.trim().toLowerCase().replace(/^\\\\/, "").replace(/\.$/, "").split(".")[0] ?? null;
  const { rows: matches } = await client.query(
    `SELECT r.username, u.id AS "userId",
            COALESCE(CASE WHEN pc."computerName" IS NULL THEN r."departmentId" ELSE d.id END, u."departmentId") AS "departmentId",
            COALESCE(resolved.name, assigned.name, r.department) AS "departmentName",
            CASE WHEN pc."computerName" IS NULL THEN r.department ELSE pc.department END AS "sourceDepartment",
            pc."computerName" IS NOT NULL AS "pcMatches"
     FROM "EmployeePrintRoster" r
     LEFT JOIN "User" u ON u."printUsername" = r.username AND u."workEmail" = r.email
     LEFT JOIN "SiteDepartment" assigned ON assigned.id = u."departmentId"
     LEFT JOIN LATERAL (
       SELECT min(a."computerName") AS "computerName", min(a.department) AS department
       FROM "EmployeePcAssignment" a JOIN "Employee" pc_employee ON pc_employee.email=a.email
       WHERE lower(btrim(a."computerName")) = $2
       HAVING count(*) = 1 AND min(pc_employee.username) = r.username
     ) pc ON true
     LEFT JOIN LATERAL (
       SELECT min(id) AS id, min(name) AS name FROM "DepartmentLookup"
       WHERE lower(btrim(name)) = lower(btrim(pc.department)) HAVING count(*) = 1
     ) d ON true
     LEFT JOIN "SiteDepartment" resolved ON resolved.id = CASE WHEN pc."computerName" IS NULL THEN r."departmentId" ELSE d.id END
     WHERE r.username = $1 OR r.email = $1
        OR ($1 ~ '@(guston|concord)[.]lk$' AND r.username = split_part($1, '@', 1))
     LIMIT 2`, [account, host],
  );
  const employee = matches.length === 1 ? matches[0] : {};
  const assignmentMatches = Boolean(employee.pcMatches);
  let billingDepartment = employee;
  const usePrinterDepartment = assignmentMatches && employee.username &&
    employee.departmentId == null && !employee.sourceDepartment?.trim();
  if (usePrinterDepartment) {
    const { rows: [department] } = await client.query(
      `SELECT d.id AS "departmentId", d.name AS "departmentName"
       FROM "PrinterQueue" q JOIN "SiteDepartment" d ON d.id = q."departmentId" WHERE q.id = $1`,
      [queueId],
    );
    if (department) billingDepartment = department;
  }

  // Check the current PC assignment before reusing an approval, without reserving twice.
  const prior = existing.rows[0];
  if (prior?.decision === "allow") {
    if (!assignmentMatches || prior.departmentId !== billingDepartment.departmentId ||
        prior.userId !== employee.userId) return null;
    return prior;
  }

  let reservedIds = [];
  let decision = "hold";
  let reason = "unresolved_employee_department";
  if (billingDepartment.departmentId) reason = "unknown_page_count";
  else if (usePrinterDepartment) reason = "printer_department_not_configured";

  if (!assignmentMatches)
    reason = sourceComputerName ? "employee_pc_assignment_mismatch" : "missing_source_computer";

  const { rows: [policy] } = pages === null || !assignmentMatches ? { rows: [] } : await client.query(
    `SELECT id, decision FROM "PrintPolicy" WHERE enabled AND "maxPages" < $1
     ORDER BY (decision = 'block') DESC, "maxPages", id LIMIT 1`, [pages],
  );
  if (policy) {
    decision = policy.decision;
    reason = `print_policy_${policy.id}`;
  } else if (unsupportedFormat && assignmentMatches) {
    reason = "unsupported_spool_format";
  }
  if (decision !== "block" && assignmentMatches && billingDepartment.departmentId && pages !== null) {
    const day = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now);
    const checkOnly = Boolean(policy) || unsupportedFormat;
    const quota = await reserve(client, billingDepartment.departmentId, day, pages, { checkOnly });
    if (!quota.allowed) {
      decision = quota.configured ? "block" : "hold";
      reason = quota.configured ? "quota_exceeded" : "quota_not_configured";
    } else if (!checkOnly) {
      reservedIds = quota.ids;
      decision = "allow";
      reason = "within_quota";
    }
  }

  const saved = await client.query(
    `INSERT INTO "PrintJob" ("queueId", "jobId", owner, pages,
        "departmentId", "departmentFallback", decision, reason, "documentName", "userId", "quotaIds", "sourceComputerName")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT ("queueId", "jobId") DO UPDATE SET
       "sourceComputerName"=COALESCE("PrintJob"."sourceComputerName",EXCLUDED."sourceComputerName"),
       owner=EXCLUDED.owner, "documentName"=EXCLUDED."documentName",
       "quotaIds" = EXCLUDED."quotaIds", pages = EXCLUDED.pages,
       "userId" = COALESCE("PrintJob"."userId", EXCLUDED."userId"),
       "departmentId" = EXCLUDED."departmentId",
       "departmentFallback" = EXCLUDED."departmentFallback", decision = EXCLUDED.decision, reason = EXCLUDED.reason
     RETURNING *`,
    [queueId, jobId, owner, pages, billingDepartment.departmentId,
      billingDepartment.departmentId == null ? billingDepartment.departmentName : null,
      decision, reason, documentName, assignmentMatches ? employee.userId : null, reservedIds, sourceComputerName],
  );
  return { ...saved.rows[0], departmentName: billingDepartment.departmentName };
}

function validJobMetadata({ jobId, owner, pages, sourceComputerName, documentName }) {
  return !(typeof jobId !== "string" || !jobId.trim() || jobId.length > 128 ||
        typeof owner !== "string" || !owner.trim() || owner.length > 256 ||
        (sourceComputerName !== null && (typeof sourceComputerName !== "string" ||
          sourceComputerName.length > 255 || sourceComputerName.includes("\0"))) ||
        (documentName !== null && (typeof documentName !== "string" ||
          documentName.length > 1024 || documentName.includes("\0"))) ||
        (pages !== null && (!Number.isInteger(pages) || pages < 1 || pages > 2147483647)));
}

module.exports = { decideJob, validJobMetadata };
