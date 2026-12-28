const { renewQuotas } = require("./quota-renewal");
const { accountingHistory } = require("./print-history");

// Both callers hold a transaction and the same per-queue/job advisory lock.
// Read reservations in a fresh statement AFTER waiting for competing plan writers.
async function lockPlans(db, departmentId, day) {
  await renewQuotas(db, day, departmentId);
  const { rows } = await db.query(`
    SELECT id FROM "DepartmentQuota" WHERE "departmentId"=$1
      AND $2::date BETWEEN "startDate" AND "endDate" ORDER BY id FOR UPDATE`, [departmentId, day]);
  return rows.map(row => row.id);
}

async function reserve(db, departmentId, day, pages, { checkOnly = false } = {}) {
  const ids = await lockPlans(db, departmentId, day);
  if (!ids.length) return { configured: false };
  // A held job must still respect quota limits, without tying up available pages.
  if (checkOnly) {
    const { rows: [plan] } = await db.query(`
      SELECT bool_and(allocated-used-reserved >= $2::int) AS fits
      FROM "DepartmentQuota" WHERE id=ANY($1::int[])`, [ids, pages]);
    return { configured: true, allowed: plan.fits, ids: [] };
  }
  const { rowCount } = await db.query(`
    UPDATE "DepartmentQuota" SET reserved=reserved+$2::int
    WHERE id=ANY($1::int[]) AND NOT EXISTS (
      SELECT FROM "DepartmentQuota" WHERE id=ANY($1) AND allocated-used-reserved < $2::int
    )`, [ids, pages]);
  return { configured: true, allowed: rowCount > 0, ids: rowCount ? ids : [] };
}

function outcome(status) {
  const flags = status.toLowerCase().split(",").map(flag => flag.trim());
  if (flags.includes("cancelled") || flags.includes("canceled")) return "cancelled";
  if (flags.includes("printed")) return "printed";
  if (flags.includes("deleted")) return "cancelled";
  return null; // Printing, Complete, Retained and disappearance are not proof of output.
}

async function settleObservation(db, agentId, windowsJobId, submittedAt, status, pages) {
  const state = outcome(status);
  if (!state || (state === "printed" && !pages)) return;
  const spool = [agentId, windowsJobId, submittedAt];
  // Observations and authorizations serialize on the same row.
  const { rows: [job] } = await db.query(`
    SELECT "queueId","jobId","printedPages",pages,"quotaIds",decision FROM "PrintJob"
    WHERE "agentId"=$1 AND "windowsJobId"=$2 AND "submittedAt"=$3 FOR UPDATE`, spool);
  if (!job || job.printedPages != null || job.decision === "block") return;
  const key = [job.queueId, job.jobId];
  let ids = job.quotaIds;
  const release = ids.length ? job.pages : 0;
  if (ids.length) {
    await db.query('SELECT id FROM "DepartmentQuota" WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
    if (state === "cancelled") await db.query(`UPDATE "PrintJob" SET "quotaIds"='{}',reason='job_cancelled'
      WHERE "queueId"=$1 AND "jobId"=$2`, key);
  } else {
    if (state !== "printed") return;
    const { rows: [history] } = await db.query(`
      SELECT "departmentId", to_char("createdAt" AT TIME ZONE 'Asia/Colombo','YYYY-MM-DD') AS day
      FROM ${accountingHistory} j WHERE "queueId"=$1 AND "jobId"=$2`, key);
    // A Windows completion is still valid when no quota applies.
    ids = history?.departmentId ? await lockPlans(db, history.departmentId, history.day) : [];
  }
  const printed = state === "printed" ? pages : 0;
  const result = await db.query(`UPDATE "DepartmentQuota"
    SET reserved=reserved-$2::int, used=used+$3::int WHERE id=ANY($1::int[])`, [ids, release, printed]);
  if (result.rowCount !== ids.length) throw new Error("Missing quota plan during settlement");
  if (printed) await db.query(`UPDATE "PrintJob" SET "printedPages"=$4,"quotaIds"=$5
    WHERE "agentId"=$1 AND "windowsJobId"=$2 AND "submittedAt"=$3`, [...spool, pages, ids]);
}

// A plan may be created after the first jobs in its period were confirmed.
// Link each job once per plan. Never rebuild counters from retention-limited history.
async function includeEarlierPrints(db, quotaId) {
  const { rows: [plan] } = await db.query(`
    WITH linked AS (
      UPDATE "PrintJob" j SET "quotaIds" = array_append(j."quotaIds", q.id)
      FROM "DepartmentQuota" q, ${accountingHistory} h
      WHERE q.id = $1 AND h."departmentId" = q."departmentId"
        AND (h."createdAt" AT TIME ZONE 'Asia/Colombo')::date BETWEEN q."startDate" AND q."endDate"
        AND (j."queueId", j."jobId") = (h."queueId", h."jobId")
        AND j."printedPages" > 0 AND NOT (q.id = ANY(j."quotaIds"))
        AND NOT EXISTS (SELECT FROM "DepartmentQuota" prior
          WHERE prior.id = ANY(j."quotaIds") AND prior."departmentId" <> q."departmentId")
      RETURNING j."printedPages"
    )
    UPDATE "DepartmentQuota" SET used = used + (SELECT sum("printedPages") FROM linked)
    WHERE id = $1 AND EXISTS (SELECT FROM linked)
    RETURNING used::double precision AS used`, [quotaId]);
  return plan?.used;
}

module.exports = { reserve, settleObservation, outcome, includeEarlierPrints };
