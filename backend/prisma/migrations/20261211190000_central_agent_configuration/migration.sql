ALTER TABLE "PrinterQueue"
    ADD COLUMN "pollIntervalMs" INTEGER,
    ADD COLUMN "configVersion" INTEGER NOT NULL DEFAULT 1,
    ADD CONSTRAINT "PrinterQueue_central_config_check" CHECK (
        "pollIntervalMs" IS NULL OR (
            "pollIntervalMs" BETWEEN 500 AND 30000
            AND "windowsQueue" IS NOT NULL
            AND length(btrim("windowsQueue")) BETWEEN 1 AND 200
            AND strpos("windowsQueue", chr(92)) = 0
        )
    );

ALTER TABLE "WindowsAgent" ADD COLUMN "appliedConfigVersion" INTEGER;

CREATE FUNCTION increment_printer_config_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW."windowsQueue", NEW."pollIntervalMs")
        IS DISTINCT FROM ROW(OLD."windowsQueue", OLD."pollIntervalMs") THEN
        NEW."configVersion" := OLD."configVersion" + 1;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "PrinterQueue_config_version"
    BEFORE UPDATE OF "windowsQueue", "pollIntervalMs" ON "PrinterQueue"
    FOR EACH ROW EXECUTE FUNCTION increment_printer_config_version();
