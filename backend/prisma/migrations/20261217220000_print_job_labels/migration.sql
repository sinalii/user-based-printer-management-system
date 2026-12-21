BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "PrintJob" IN ACCESS EXCLUSIVE MODE;
-- Refuse to discard historical names that cannot be reconstructed on other installations.
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM "PrintJob" j LEFT JOIN "User" u ON u.id=j."userId"
    WHERE j."employeeName" IS NOT NULL
      AND j."employeeName" IS DISTINCT FROM coalesce(u."displayName",u."printUsername",j.owner)
  ) THEN
    RAISE EXCEPTION 'Review historical employee name snapshots before dropping PrintJob.employeeName';
  END IF;
END $$;
UPDATE "PrintJob" j SET "departmentName"=NULL FROM "Department" d
WHERE j."departmentId"=d.id AND j."departmentName"=d.name;
ALTER TABLE "PrintJob" DROP COLUMN "employeeName";
ALTER TABLE "PrintJob" RENAME COLUMN "departmentName" TO "departmentFallback";
COMMIT;
