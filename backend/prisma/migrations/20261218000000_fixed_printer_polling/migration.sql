BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "PrinterQueue" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM "PrinterQueue" WHERE "windowsQueue" IS NOT NULL AND "pollIntervalMs" IS NULL) THEN
        RAISE EXCEPTION 'Review locally managed printers with stored queue names before enabling central configuration';
    END IF;
END $$;
UPDATE "PrinterQueue" SET "pollIntervalMs" = 500 WHERE "pollIntervalMs" <> 500;
DROP TRIGGER "PrinterQueue_config_version" ON "PrinterQueue";
ALTER TABLE "PrinterQueue" DROP CONSTRAINT "PrinterQueue_central_config_check",
    DROP COLUMN "pollIntervalMs",
    ADD CONSTRAINT "PrinterQueue_central_config_check" CHECK (
        "windowsQueue" IS NULL OR
        (length(btrim("windowsQueue")) BETWEEN 1 AND 200 AND strpos("windowsQueue", chr(92)) = 0)
    );
CREATE OR REPLACE FUNCTION increment_printer_config_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."windowsQueue" IS DISTINCT FROM OLD."windowsQueue" THEN
        NEW."configVersion" := OLD."configVersion" + 1;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "PrinterQueue_config_version" BEFORE UPDATE OF "windowsQueue"
ON "PrinterQueue" FOR EACH ROW EXECUTE FUNCTION increment_printer_config_version();
COMMIT;
