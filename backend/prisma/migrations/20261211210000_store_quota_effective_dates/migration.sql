BEGIN;

ALTER TABLE "DepartmentQuota" ADD COLUMN "startDate" DATE;

WITH periods AS (
    SELECT "departmentId", period,
        CASE WHEN length(period) = 7 THEN (period || '-01')::date
            ELSE left(period, 10)::date END AS first_day
    FROM "DepartmentQuota"
)
UPDATE "DepartmentQuota" AS q
SET "startDate" = p.first_day,
    "endDate" = COALESCE(q."endDate", CASE
        WHEN length(p.period) = 7 THEN (p.first_day + INTERVAL '1 month - 1 day')::date
        WHEN right(p.period, 2) = '-W' THEN p.first_day + 6
        ELSE p.first_day
    END)
FROM periods AS p
WHERE q."departmentId" = p."departmentId" AND q.period = p.period;

ALTER TABLE "DepartmentQuota"
    ALTER COLUMN "startDate" SET NOT NULL,
    ALTER COLUMN "endDate" SET NOT NULL,
    ADD CONSTRAINT "DepartmentQuota_date_order_check" CHECK ("startDate" <= "endDate");

COMMIT;
