DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'DirectoryPrintUser' AND column_name = 'pcUsername'
    ) THEN
        ALTER VIEW "DirectoryPrintUser" RENAME COLUMN username TO "computerName";
        ALTER VIEW "DirectoryPrintUser" RENAME COLUMN "pcUsername" TO "computerAccount";
    END IF;
END
$$;

CREATE OR REPLACE VIEW "DirectoryPrintUser" AS
SELECT "computerName", department, "computerAccount"
FROM "DirectoryComputer";
