BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "PrintJob", "DepartmentQuota" IN SHARE ROW EXCLUSIVE MODE;
-- Older installations may already have charged authorizations. Never bill these twice.
DO $$
BEGIN
  IF EXISTS (SELECT FROM "PrintJob" WHERE decision = 'allow') THEN
    RAISE EXCEPTION 'Reconcile existing authorizations before installing confirmed accounting';
  END IF;
END $$;
CREATE TABLE "QuotaCharge" (
  "queueId" text NOT NULL REFERENCES "PrinterQueue"(id) ON UPDATE CASCADE,
  "jobId" text NOT NULL,
  "departmentId" integer NOT NULL,
  period text NOT NULL,
  pages integer NOT NULL CHECK (pages > 0),
  state text NOT NULL CHECK (state IN ('reserved','printed','cancelled')),
  PRIMARY KEY ("queueId","jobId",period),
  FOREIGN KEY ("departmentId",period) REFERENCES "DepartmentQuota"("departmentId",period) ON UPDATE CASCADE
);
CREATE INDEX "QuotaCharge_plan_state" ON "QuotaCharge" ("departmentId",period,state);
COMMIT;
