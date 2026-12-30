// Read-only history. Observations are not quota decisions or proof of completion.
// HeldPrintJobs.JobId uses the agent host, Windows ID and UTC .NET ticks.
const { expiresAt } = require("./print-retention");
// Use the original decision's IDs, never the current department of its owner.
// Unmatched owners and directory departments may have no portal or department row.
const printDecisions = `(
  SELECT j."queueId", j."jobId", j.owner, j.pages, j."printedPages",
         COALESCE(u."displayName", u."printUsername", j.owner) AS "employeeName",
         j."userId", j."sourceComputerName", j."documentName",
         j."departmentId", COALESCE(j."departmentFallback", d.name) AS "departmentName",
         j.decision, j.reason, j."createdAt", j.status AS "queueStatus"
  FROM "PrintJob" j
  LEFT JOIN "User" u ON u.id=j."userId"
  LEFT JOIN "SiteDepartment" d ON d.id=j."departmentId"
  WHERE j.decision IS NOT NULL
)`;

const observations = (unconfirmed = false) => `(
  SELECT s."queueId", s."jobId", s.owner, s.pages, s."printedPages", u."displayName", u.id, s."sourceComputerName",
         s."documentName", d.id AS "departmentId", d.name, 'observed', CASE WHEN s."printedPages" IS NOT NULL THEN 'Printed according to Windows.'
           ELSE 'Observed in Windows queue. Completion unconfirmed.' END,
         s."submittedAt" AS "createdAt", s.status AS "queueStatus"
  FROM "PrintJob" s
  JOIN "PrinterQueue" q ON q.id = s."queueId"
  CROSS JOIN LATERAL (SELECT lower(btrim(s.owner)) AS account) key
  LEFT JOIN "User" u ON u."printUsername" = regexp_replace(key.account, '^guston0?[\\\\]', '')
  LEFT JOIN "EmployeePrintRoster" r ON r.username = u."printUsername" AND r.email = u."workEmail"
  LEFT JOIN "SiteDepartment" d ON d.id = coalesce(r."departmentId", u."departmentId", q."departmentId")
  WHERE s.decision IS NULL ${unconfirmed ? 'AND s."printedPages" IS NULL' : ""}
)`;

const accountingHistory = `(
  SELECT * FROM ${printDecisions} decisions
  UNION ALL
  SELECT * FROM ${observations()} sightings
)`;

// Hide expired jobs between cleanup runs.
const printHistory = `(SELECT * FROM ${accountingHistory} history
  WHERE ${expiresAt('history."createdAt"')} > now())`;

// A null department is reserved for the organization-wide admin chart.
function weeklyPrintUsage(pool, departmentId) {
  const today = "(now() AT TIME ZONE 'Asia/Colombo')::date";
  const jobDay = "(j.\"createdAt\" AT TIME ZONE 'Asia/Colombo')::date";
  return pool.query(`WITH volume AS (
        SELECT ${jobDay} AS day, sum(j."printedPages") AS pages
        FROM ${printHistory} j WHERE ${jobDay} BETWEEN ${today} - 6 AND ${today}
          AND ($1::int IS NULL OR j."departmentId" = $1)
        GROUP BY 1
      )
      SELECT to_char(${today} - days.ago, 'YYYY-MM-DD') AS day, COALESCE(volume.pages, 0) AS pages
      FROM generate_series(6, 0, -1) AS days(ago)
      LEFT JOIN volume ON volume.day = ${today} - days.ago
      ORDER BY days.ago DESC`, [departmentId]);
}

// Quota counters are bigint. Preserve the numeric fields expected by the portal.
const quotaUsage = `(
  SELECT id, "departmentId", "periodType", period, "startDate", "endDate", allocated, "recurringAllowance",
         "allocationChangedAt", used::double precision AS used, reserved::double precision AS reserved
  FROM "DepartmentQuotaUsage"
)`;

// Match the budget report. Approved requests are already included in allocated.
const normalAllowance = (plan, extra) =>
  `COALESCE(${plan}."recurringAllowance", greatest(0, ${plan}.allocated - ${extra}))`;
const withMonthlyAllowance = source => `(
  SELECT q.*, CASE WHEN q."periodType" = 'monthly' THEN
    ${normalAllowance("q", "COALESCE(r.extra, 0)")}::double precision END AS "normalPages"
  FROM ${source} q LEFT JOIN (
    SELECT "quotaId", sum(pages) AS extra FROM "QuotaRequest"
    WHERE status = 'approved' GROUP BY "quotaId"
  ) r ON r."quotaId" = q.id
)`;

// Queue sightings without a settlement are context only. Never debit a quota from these totals.
const adminQuotaUsage = `(
  WITH daily AS MATERIALIZED (
    SELECT j."departmentId", (j."createdAt" AT TIME ZONE 'Asia/Colombo')::date AS day,
           sum(j.pages) AS pages
    FROM ${observations(true)} j
    WHERE ${expiresAt('j."createdAt"')} > now()
    GROUP BY 1, 2
  )
  SELECT q.*, COALESCE((
    SELECT sum(o.pages) FROM daily o
    WHERE o."departmentId" = q."departmentId" AND o.day BETWEEN q."startDate" AND q."endDate"
  ), 0)::double precision AS "observedPages"
  FROM ${quotaUsage} q
)`;

// Use the original account ID when available. Unlinked Windows accounts retain their domain.
const employeeKey = `COALESCE('user:' || j."userId"::text, 'owner:' || lower(btrim(j.owner)))`;

// Raw jobs have a null decision until evaluated. History calls these observations.
const unconfirmedJobs = `count(j."jobId") FILTER (WHERE j."printedPages" IS NULL
  AND (j.decision IS NULL OR j.decision IN ('allow', 'observed')))`;

module.exports = { weeklyPrintUsage, unconfirmedJobs, employeeKey, adminQuotaUsage, printDecisions, printHistory, accountingHistory, quotaUsage, normalAllowance, withMonthlyAllowance };
