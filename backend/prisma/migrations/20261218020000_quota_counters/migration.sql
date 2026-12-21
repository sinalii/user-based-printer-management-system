BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "QuotaCharge", "DepartmentQuota", "PrintJob", "SpoolerJob" IN ACCESS EXCLUSIVE MODE;
ALTER TABLE "DepartmentQuota"
  ADD COLUMN used bigint NOT NULL DEFAULT 0 CHECK (used >= 0),
  ADD COLUMN reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0);
UPDATE "DepartmentQuota" q SET used=t.used, reserved=t.reserved
FROM "QuotaChargeTotals" t WHERE q.id=t."quotaId";

ALTER TABLE "PrintJob" ADD COLUMN "reservedQuotaIds" integer[] NOT NULL DEFAULT '{}';
ALTER TABLE "SpoolerJob" ADD COLUMN "printedPages" integer CHECK ("printedPages" > 0),
  ADD COLUMN "printedQuotaIds" integer[] NOT NULL DEFAULT '{}';

CREATE VIEW "SpoolerAccounting" AS
SELECT a."queueId", a."computerName" || '-' || s."windowsJobId" || '-' ||
  (621355968000000000 + (extract(epoch FROM s."submittedAt") * 10000000)::bigint) AS "jobId",
  s."agentId", s."windowsJobId", s."submittedAt", s."printedPages", s."printedQuotaIds"
FROM "SpoolerJob" s JOIN "WindowsAgent" a ON a.id=s."agentId";

UPDATE "PrintJob" j SET "reservedQuotaIds"=r.ids FROM (
 SELECT "queueId","jobId",pages,array_agg("quotaId" ORDER BY "quotaId") ids
 FROM "QuotaCharge" WHERE state='reserved' GROUP BY 1,2,3
) r WHERE j."queueId"=r."queueId" AND j."jobId"=r."jobId" AND j.pages=r.pages;
UPDATE "PrintJob" j SET reason='job_cancelled' FROM "QuotaCharge" c
WHERE c.state='cancelled' AND j."queueId"=c."queueId" AND j."jobId"=c."jobId";
UPDATE "SpoolerJob" s SET "printedPages"=p.pages,"printedQuotaIds"=p.ids
FROM "SpoolerAccounting" a JOIN (
 SELECT "queueId","jobId",pages,array_agg("quotaId" ORDER BY "quotaId") ids
 FROM "QuotaCharge" WHERE state='printed' GROUP BY 1,2,3
) p USING ("queueId","jobId")
WHERE (s."agentId",s."windowsJobId",s."submittedAt")=(a."agentId",a."windowsJobId",a."submittedAt");
DO $$ BEGIN
 IF EXISTS (SELECT FROM "QuotaCharge" c WHERE
   (state='reserved' AND NOT EXISTS (SELECT FROM "PrintJob" j WHERE j."queueId"=c."queueId" AND j."jobId"=c."jobId" AND c."quotaId"=ANY(j."reservedQuotaIds")))
   OR (state='printed' AND NOT EXISTS (SELECT FROM "SpoolerAccounting" a WHERE a."queueId"=c."queueId" AND a."jobId"=c."jobId" AND a."printedPages"=c.pages AND c."quotaId"=ANY(a."printedQuotaIds")))
   OR (state='cancelled' AND NOT EXISTS (SELECT FROM "PrintJob" j WHERE j."queueId"=c."queueId" AND j."jobId"=c."jobId"))) THEN
   RAISE EXCEPTION 'Unmatched quota charges require reconciliation';
 END IF;
END $$;
DROP VIEW "DepartmentQuotaUsage";
CREATE VIEW "DepartmentQuotaUsage" AS
 SELECT q."departmentId",q.allocated,q."endDate",q."startDate",q."allocationChangedAt",
 q."recurringAllowance",q.id,q."periodType",quota_label(q."periodType",q."startDate") AS period,
 q.used,q.reserved FROM "DepartmentQuota" q;
DROP VIEW "QuotaChargeTotals";
DROP TABLE "QuotaCharge";

CREATE FUNCTION release_expired_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM "DepartmentQuota" WHERE id=ANY(OLD."reservedQuotaIds") ORDER BY id FOR UPDATE;
 UPDATE "DepartmentQuota" SET reserved=reserved-OLD.pages WHERE id=ANY(OLD."reservedQuotaIds");
 RETURN OLD;
END $$;
CREATE TRIGGER release_expired_reservation BEFORE DELETE ON "PrintJob"
 FOR EACH ROW WHEN (cardinality(OLD."reservedQuotaIds")>0) EXECUTE FUNCTION release_expired_reservation();
-- Array elements cannot use a normal FK. Keep referenced plans stable.
CREATE FUNCTION protect_accounted_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.used<>0 OR OLD.reserved<>0 OR
    EXISTS (SELECT FROM "PrintJob" WHERE OLD.id=ANY("reservedQuotaIds")) OR
    EXISTS (SELECT FROM "SpoolerJob" WHERE OLD.id=ANY("printedQuotaIds")) THEN
   RAISE EXCEPTION 'Quota plan % has accounting history', OLD.id USING ERRCODE='23503';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_accounted_plan BEFORE DELETE OR UPDATE OF id ON "DepartmentQuota"
 FOR EACH ROW EXECUTE FUNCTION protect_accounted_plan();
COMMIT;
