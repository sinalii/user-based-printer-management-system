BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "PrintJob", "SpoolerJob" IN ACCESS EXCLUSIVE MODE;

-- Matches HeldPrintJobs.JobId: machine, Windows job number and .NET UTC ticks.
CREATE FUNCTION windows_print_key(host text, n bigint, submitted timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT upper(host) || '-' || n || '-' ||
    (621355968000000000 + (extract(epoch FROM submitted)*10000000)::bigint)
$$;

DROP TRIGGER release_expired_reservation ON "PrintJob";
ALTER TABLE "PrintJob" RENAME COLUMN "reservedQuotaIds" TO "quotaIds";
ALTER TABLE "PrintJob"
  ALTER COLUMN decision DROP NOT NULL, ALTER COLUMN reason DROP NOT NULL,
  ADD COLUMN "agentId" text REFERENCES "WindowsAgent"(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD COLUMN "windowsJobId" bigint,
  ADD COLUMN "submittedAt" timestamptz,
  ADD COLUMN "observedAt" timestamptz,
  ADD COLUMN status text,
  ADD COLUMN present boolean,
  ADD COLUMN "printedPages" integer CHECK ("printedPages">0),
  ADD CONSTRAINT "PrintJob_observation" CHECK (
    num_nonnulls("agentId","windowsJobId","submittedAt","observedAt",status,present) IN (0,6)
    AND (decision IS NOT NULL OR "agentId" IS NOT NULL)
    AND (decision IS NULL)=(reason IS NULL)
    AND ("printedPages" IS NULL OR "agentId" IS NOT NULL)),
  ADD UNIQUE ("agentId","windowsJobId","submittedAt");

INSERT INTO "PrintJob" AS j ("queueId","jobId",owner,pages,"documentName","sourceComputerName",
  "createdAt","agentId","windowsJobId","submittedAt","observedAt",status,present,"printedPages","quotaIds")
SELECT a."queueId",windows_print_key(a."computerName",s."windowsJobId",s."submittedAt"),
  s.owner,s.pages,s."documentName",s."sourceComputerName",s."submittedAt",s."agentId",s."windowsJobId",
  s."submittedAt",s."observedAt",s.status,s.present,s."printedPages",s."printedQuotaIds"
FROM "SpoolerJob" s JOIN "WindowsAgent" a ON a.id=s."agentId"
ON CONFLICT ("queueId","jobId") DO UPDATE SET
  "agentId"=excluded."agentId","windowsJobId"=excluded."windowsJobId",
  "submittedAt"=excluded."submittedAt","observedAt"=excluded."observedAt",
  status=excluded.status,present=excluded.present,"printedPages"=excluded."printedPages",
  "quotaIds"=CASE WHEN excluded."printedPages" IS NULL THEN j."quotaIds" ELSE excluded."quotaIds" END
WHERE excluded."printedPages" IS NULL OR cardinality(j."quotaIds")=0;

DO $$ BEGIN
 IF (SELECT count(*) FROM "PrintJob" WHERE "agentId" IS NOT NULL) <> (SELECT count(*) FROM "SpoolerJob") THEN
   RAISE EXCEPTION 'Unmatched or conflicting spool jobs';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION release_expired_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM "DepartmentQuota" WHERE id=ANY(OLD."quotaIds") ORDER BY id FOR UPDATE;
 UPDATE "DepartmentQuota" SET reserved=reserved-OLD.pages WHERE id=ANY(OLD."quotaIds");
 RETURN OLD;
END $$;
CREATE TRIGGER release_expired_reservation BEFORE DELETE ON "PrintJob"
 FOR EACH ROW WHEN (OLD."printedPages" IS NULL AND cardinality(OLD."quotaIds")>0)
 EXECUTE FUNCTION release_expired_reservation();

CREATE OR REPLACE FUNCTION protect_accounted_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.used<>0 OR OLD.reserved<>0 OR EXISTS (SELECT FROM "PrintJob" WHERE OLD.id=ANY("quotaIds")) THEN
   RAISE EXCEPTION 'Quota plan % has accounting history', OLD.id USING ERRCODE='23503';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP VIEW "SpoolerAccounting";
DROP TABLE "SpoolerJob";
CREATE INDEX "PrintJob_submittedAt_idx" ON "PrintJob" ("submittedAt");
COMMIT;
