// Each department and frequency renews independently. A one-off plan stops
// that frequency, so filter out null allowances only after picking the latest plan.
async function renewQuotas(db, day = null, departmentId = null) {
  return db.query(`WITH calendar AS (
      SELECT COALESCE($1::date, (now() AT TIME ZONE 'Asia/Colombo')::date)::timestamp AS today
    ), cycles(kind, unit, step) AS (
      VALUES ('daily'::"QuotaPeriodType", 'day', interval '1 day'),
             ('weekly', 'week', interval '1 week'),
             ('monthly', 'month', interval '1 month')
    ), latest AS (
      SELECT DISTINCT ON (q."departmentId", kind)
        q."departmentId", kind, step, q."recurringAllowance",
        date_trunc(unit, q."startDate"::timestamp) AS anchor, date_trunc(unit, today) AS target
      FROM "DepartmentQuota" q JOIN cycles ON kind=q."periodType" CROSS JOIN calendar
      WHERE q."startDate" < date_trunc(unit, today) + step
        AND ($2::int IS NULL OR q."departmentId" = $2)
      ORDER BY q."departmentId", kind, q."startDate" DESC
    )
    INSERT INTO "DepartmentQuota" ("departmentId", "periodType", allocated, "recurringAllowance",
      "startDate", "endDate", "allocationChangedAt")
    SELECT "departmentId", kind, "recurringAllowance", "recurringAllowance",
      beginning::date, (beginning + step)::date - 1, now()
    FROM latest CROSS JOIN LATERAL generate_series(anchor + step, target, step) AS dates(beginning)
    WHERE "recurringAllowance" IS NOT NULL
    ORDER BY "departmentId", kind, beginning
    ON CONFLICT DO NOTHING`, [day, departmentId]);
}

module.exports = { renewQuotas };
