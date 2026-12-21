BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Department" ADD CONSTRAINT "Department_nonblank" CHECK (btrim(name) <> '');
CREATE UNIQUE INDEX "Department_normalized_name_key" ON "Department" (lower(btrim(name)));
DROP INDEX "Department_name_key";

ALTER TABLE "DepartmentQuota" ADD CONSTRAINT "DepartmentQuota_calendar" CHECK (
  CASE
    WHEN period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN left(period,4) <> '0000'
    WHEN period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-W)?$' THEN
      CASE WHEN pg_input_is_valid(left(period,10), 'date')
        THEN right(period,2) <> '-W' OR extract(isodow FROM left(period,10)::date) = 1
        ELSE false END
    ELSE false END
);
ALTER TABLE "DirectorySyncRun"
  ADD CONSTRAINT "DirectorySyncRun_state" CHECK (status IN ('queued','running','succeeded','failed')),
  ADD CONSTRAINT "DirectorySyncRun_times" CHECK ("finishedAt" >= "startedAt"),
  ADD CONSTRAINT "DirectorySyncRun_totals" CHECK (
    "newEmployees" >= 0 AND "updatedEmployees" >= 0 AND "deactivatedEmployees" >= 0 AND "computerCount" >= 0);
ALTER TABLE "QuotaRequest" ADD CONSTRAINT "QuotaRequest_review" CHECK (
  (status = 'pending' AND "decidedAt" IS NULL) OR
  (status IN ('approved','rejected') AND "decidedAt" IS NOT NULL AND "decidedAt" >= "createdAt"));
ALTER TABLE "SpoolerJob" ADD CONSTRAINT "SpoolerJob_pages_positive" CHECK (pages > 0);
ALTER TABLE "SpoolerEvent" ADD CONSTRAINT "SpoolerEvent_pages_positive" CHECK (pages > 0);

-- Do not infer historical writer time zones or discard legacy identities on populated deployments.
LOCK TABLE "PrintJob" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM "PrintJob") THEN
    RAISE EXCEPTION 'Review existing job timestamps and directory GUIDs before migrating';
  END IF;
END $$;
ALTER TABLE "PrintJob"
  ADD CONSTRAINT "PrintJob_pages_positive" CHECK (pages > 0),
  ADD CONSTRAINT "PrintJob_outcome" CHECK (decision IN ('allow','hold','block')),
  ALTER COLUMN "createdAt" TYPE timestamptz(3) USING "createdAt" AT TIME ZONE 'UTC',
  DROP COLUMN "directoryGuid";
COMMIT;
