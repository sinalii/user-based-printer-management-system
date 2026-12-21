BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "DepartmentQuota" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "QuotaCharge" IN SHARE MODE;

CREATE VIEW "QuotaChargeTotals" AS
SELECT "departmentId", period,
       COALESCE(sum(pages) FILTER (WHERE state = 'printed'), 0) AS used,
       COALESCE(sum(pages) FILTER (WHERE state = 'reserved'), 0) AS reserved
FROM "QuotaCharge"
WHERE state IN ('printed', 'reserved')
GROUP BY "departmentId", period;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM "DepartmentQuota" q
    LEFT JOIN "QuotaChargeTotals" t USING ("departmentId", period)
    WHERE q.used IS DISTINCT FROM COALESCE(t.used, 0)
  ) THEN
    RAISE EXCEPTION 'Reconcile stored quota usage with printed charges before removing used';
  END IF;
END $$;

ALTER TABLE "DepartmentQuota" DROP COLUMN used;
CREATE VIEW "DepartmentQuotaUsage" AS
SELECT q.*, COALESCE(t.used, 0) AS used, COALESCE(t.reserved, 0) AS reserved
FROM "DepartmentQuota" q
LEFT JOIN "QuotaChargeTotals" t USING ("departmentId", period);
COMMIT;
