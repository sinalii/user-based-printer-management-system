BEGIN;

LOCK TABLE "DirectoryComputer" IN ACCESS EXCLUSIVE MODE;

DROP VIEW "DirectoryPrintUser";

ALTER TABLE "DirectoryComputer"
  DROP CONSTRAINT "DirectoryComputer_pkey",
  ADD CONSTRAINT "DirectoryComputer_pkey" PRIMARY KEY ("computerName"),
  ADD CONSTRAINT "DirectoryComputer_valid_computerName_check"
    CHECK ("computerName" <> '' AND "computerName" = btrim("computerName")),
  DROP COLUMN "computerAccount";

CREATE UNIQUE INDEX "DirectoryComputer_normalized_computerName_key"
  ON "DirectoryComputer" (lower(btrim("computerName")));

CREATE VIEW "DirectoryPrintUser" AS
SELECT "computerName", department FROM "DirectoryComputer";

COMMIT;
