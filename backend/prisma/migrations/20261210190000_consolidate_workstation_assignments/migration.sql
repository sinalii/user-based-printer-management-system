BEGIN;

LOCK TABLE "DirectoryComputer", "EmployeePcAssignment" IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "EmployeePcAssignment" ADD COLUMN "assignedEmployeeAdGuid" UUID;

UPDATE "EmployeePcAssignment" a
SET "assignedEmployeeAdGuid" = c."assignedEmployeeAdGuid"
FROM "DirectoryComputer" c
WHERE lower(btrim(c."computerName")) = lower(btrim(a."computerName"))
  AND c."assignedEmployeeAdGuid" IS NOT NULL;

CREATE UNIQUE INDEX "EmployeePcAssignment_normalized_computerName_key"
  ON "EmployeePcAssignment" (lower(btrim("computerName")));

DROP VIEW "DirectoryPrintUser";
DROP TABLE "DirectoryComputer";

COMMIT;
