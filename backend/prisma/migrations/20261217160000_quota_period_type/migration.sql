BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "DepartmentQuota", "QuotaCharge", "QuotaRequest" IN ACCESS EXCLUSIVE MODE;
DROP VIEW "DepartmentQuotaUsage";
DROP VIEW "QuotaChargeTotals";

CREATE TYPE "QuotaPeriodType" AS ENUM ('monthly', 'weekly', 'daily');
ALTER TABLE "DepartmentQuota" ADD COLUMN id serial,
  ADD COLUMN "periodType" "QuotaPeriodType";
UPDATE "DepartmentQuota" SET "periodType" = (CASE
  WHEN length(period)=7 THEN 'monthly'
  WHEN right(period,2)='-W' THEN 'weekly' ELSE 'daily' END)::"QuotaPeriodType";

-- A calendar key is derived only for existing client labels and audit messages.
CREATE FUNCTION quota_label(kind "QuotaPeriodType", first_day date) RETURNS text
LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE kind
    WHEN 'monthly' THEN to_char(first_day::timestamp,'YYYY-MM')
    WHEN 'weekly' THEN to_char(date_trunc('week',first_day::timestamp),'YYYY-MM-DD') || '-W'
    ELSE to_char(first_day::timestamp,'YYYY-MM-DD') END
$$;
DO $$
BEGIN
  IF EXISTS (SELECT FROM "DepartmentQuota" WHERE period IS DISTINCT FROM quota_label("periodType","startDate")) THEN
    RAISE EXCEPTION 'Resolve inconsistent quota start dates before replacing period';
  END IF;
END $$;

ALTER TABLE "QuotaRequest" ADD COLUMN "quotaId" integer;
ALTER TABLE "QuotaCharge" ADD COLUMN "quotaId" integer;
UPDATE "QuotaRequest" r SET "quotaId"=q.id FROM "DepartmentQuota" q
WHERE q."departmentId"=r."departmentId" AND q.period=r.period;
UPDATE "QuotaCharge" c SET "quotaId"=q.id FROM "DepartmentQuota" q
WHERE q."departmentId"=c."departmentId" AND q.period=c.period;

ALTER TABLE "QuotaRequest" ALTER COLUMN "quotaId" SET NOT NULL, DROP COLUMN "departmentId", DROP COLUMN period;
ALTER TABLE "QuotaCharge" ALTER COLUMN "quotaId" SET NOT NULL, DROP COLUMN "departmentId", DROP COLUMN period;
ALTER TABLE "DepartmentQuota" ALTER COLUMN "periodType" SET NOT NULL, DROP COLUMN period;
ALTER TABLE "DepartmentQuota" ADD PRIMARY KEY (id),
  ADD CONSTRAINT "DepartmentQuota_renewal" CHECK ("monthlyAllowance" IS NULL OR
    ("periodType"='monthly' AND "monthlyAllowance">=0));
-- Partial months and weeks still occupy their original calendar slot.
CREATE UNIQUE INDEX "DepartmentQuota_calendar_key" ON "DepartmentQuota" ("departmentId","periodType",
  (CASE "periodType" WHEN 'monthly' THEN date_trunc('month',"startDate"::timestamp)::date
    WHEN 'weekly' THEN date_trunc('week',"startDate"::timestamp)::date ELSE "startDate" END));
ALTER TABLE "QuotaRequest" ADD FOREIGN KEY ("quotaId") REFERENCES "DepartmentQuota"(id) ON UPDATE CASCADE ON DELETE CASCADE;
CREATE INDEX "QuotaRequest_quotaId_createdAt_idx" ON "QuotaRequest" ("quotaId","createdAt");
ALTER TABLE "QuotaCharge" ADD PRIMARY KEY ("queueId","jobId","quotaId"),
  ADD FOREIGN KEY ("quotaId") REFERENCES "DepartmentQuota"(id) ON UPDATE CASCADE;
CREATE INDEX "QuotaCharge_plan_state" ON "QuotaCharge" ("quotaId",state);

CREATE VIEW "QuotaChargeTotals" AS
SELECT "quotaId", COALESCE(sum(pages) FILTER (WHERE state='printed'),0) AS used,
  COALESCE(sum(pages) FILTER (WHERE state='reserved'),0) AS reserved
FROM "QuotaCharge" WHERE state IN ('printed','reserved') GROUP BY "quotaId";
CREATE VIEW "DepartmentQuotaUsage" AS
SELECT q.*, quota_label(q."periodType",q."startDate") AS period,
  COALESCE(t.used,0) AS used, COALESCE(t.reserved,0) AS reserved
FROM "DepartmentQuota" q LEFT JOIN "QuotaChargeTotals" t ON t."quotaId"=q.id;

CREATE OR REPLACE FUNCTION public.log_admin_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE event text; label text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'Department' THEN
      event := CASE WHEN TG_OP='INSERT' THEN 'Department created' ELSE 'Department renamed' END;
      label := NEW.name;
    WHEN 'PrinterQueue' THEN
      event := CASE WHEN TG_OP='INSERT' THEN 'Printer registered' ELSE 'Printer updated' END;
      label := NEW.name;
    WHEN 'DepartmentQuota' THEN
      IF TG_OP='UPDATE' AND OLD.allocated IS NOT DISTINCT FROM NEW.allocated THEN RETURN NEW; END IF;
      event := 'Quota set';
      label := concat((SELECT name FROM "Department" WHERE id=NEW."departmentId"), ' / ', quota_label(NEW."periodType",NEW."startDate"));
    WHEN 'QuotaRequest' THEN
      event := 'Quota request ' || NEW.status; label := NEW.id::text;
    WHEN 'PrintPolicy' THEN
      event := CASE WHEN TG_OP='INSERT' THEN 'Print policy created' ELSE 'Print policy updated' END;
      label := NEW.name;
  END CASE;
  INSERT INTO "AdminAudit" (action,subject) VALUES (event,label);
  RETURN NEW;
END $$;
COMMIT;
