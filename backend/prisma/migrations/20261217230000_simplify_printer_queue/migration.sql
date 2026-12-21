BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "PrinterQueue" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM "PrinterQueue" WHERE "ipAddress" IS NOT NULL
    OR driver IS NOT NULL OR "groupName" IS NOT NULL OR "connectionType" IS NOT NULL) THEN
    RAISE EXCEPTION 'Review populated printer inventory fields before removing them';
  END IF;
END $$;
ALTER TABLE "PrinterQueue"
  DROP COLUMN location,
  DROP COLUMN "ipAddress",
  DROP COLUMN driver,
  DROP COLUMN "groupName",
  DROP COLUMN "connectionType";
COMMIT;
