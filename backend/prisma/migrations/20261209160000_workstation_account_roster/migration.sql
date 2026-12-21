BEGIN;

LOCK TABLE "DirectoryIdentity", "DirectoryComputer", "EmployeePcAssignment", "User", "PrintJob"
    IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "User"
    ADD COLUMN "workEmail" TEXT UNIQUE,
    ADD COLUMN "printUsername" TEXT UNIQUE,
    ADD COLUMN "displayName" TEXT,
    ADD COLUMN "setupTokenHash" TEXT UNIQUE,
    ADD COLUMN "setupExpiresAt" TIMESTAMPTZ;

ALTER TABLE "DirectoryComputer" ADD COLUMN "employeeGuid" UUID;

UPDATE "DirectoryComputer" c SET "employeeGuid" = m."objectGuid"
FROM "DirectoryEmployeeComputer" m
WHERE c."computerName" = m."computerName";

CREATE VIEW "EmployeePrintRoster" AS
WITH grouped AS (
    SELECT lower(btrim(username)) AS username,
           CASE WHEN count(DISTINCT lower(nullif(btrim(email), ''))) = 1
                THEN min(lower(nullif(btrim(email), ''))) END AS email,
           CASE WHEN count(DISTINCT lower(nullif(btrim(department), ''))) = 1
                THEN min(nullif(btrim(department), '')) END AS department
    FROM "EmployeePcAssignment"
    WHERE nullif(btrim(username), '') IS NOT NULL
    GROUP BY 1
), shared_emails AS (
    SELECT lower(btrim(email)) AS email
    FROM "EmployeePcAssignment"
    WHERE nullif(btrim(email), '') IS NOT NULL
    GROUP BY 1
    HAVING count(DISTINCT lower(btrim(username))) > 1
)
SELECT g.username, CASE WHEN s.email IS NULL THEN g.email END AS email,
       g.department, d.id AS "departmentId"
FROM grouped g
LEFT JOIN shared_emails s ON s.email = g.email
LEFT JOIN LATERAL (
    SELECT min(id) AS id FROM "Department"
    WHERE lower(btrim(name)) = lower(btrim(g.department)) HAVING count(*) = 1
) d ON true;

UPDATE "User" u
SET "workEmail" = r.email, "printUsername" = r.username, "displayName" = e."displayName",
    "departmentId" = COALESCE(u."departmentId", r."departmentId", e."departmentId")
FROM "DirectoryIdentity" e JOIN "EmployeePrintRoster" r ON r.username = lower(btrim(e.username))
WHERE e."objectGuid" = u."directoryGuid" AND e.active AND r.email IS NOT NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "User" WHERE "directoryGuid" IS NOT NULL AND "workEmail" IS NULL) THEN
        RAISE EXCEPTION 'Some existing directory-linked portal accounts have no unique workstation roster email';
    END IF;
END
$$;

ALTER TABLE "PrintJob" ADD COLUMN "userId" INTEGER
    REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE;
UPDATE "PrintJob" j SET "userId" = u.id FROM "User" u
WHERE u."directoryGuid" = j."directoryGuid";
CREATE INDEX "PrintJob_userId_createdAt_idx" ON "PrintJob"("userId", "createdAt");

DROP FUNCTION refresh_employee_pc_assignments();
DROP VIEW "DirectoryEmployeeComputer";

ALTER TABLE "PrintJob" DROP CONSTRAINT "PrintJob_directoryGuid_fkey";
ALTER TABLE "User" DROP COLUMN "directoryGuid";
ALTER TABLE "User" RENAME COLUMN "directoryVerifiedAt" TO "managerRequestedAt";
DROP TABLE "DirectoryIdentity";

COMMIT;
