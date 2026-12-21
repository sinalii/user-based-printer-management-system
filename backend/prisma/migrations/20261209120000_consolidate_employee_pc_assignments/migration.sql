BEGIN;

LOCK TABLE "DirectoryEmployee", "EmployeePcAssignment" IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "EmployeePcAssignment"
    DROP CONSTRAINT "EmployeePcAssignment_pkey",
    ALTER COLUMN "computerName" DROP NOT NULL,
    ADD COLUMN id SERIAL PRIMARY KEY,
    ADD COLUMN "objectGuid" UUID UNIQUE,
    ADD COLUMN "employeeGuid" UUID,
    ADD COLUMN "principalName" TEXT,
    ADD COLUMN "displayName" TEXT,
    ADD COLUMN email TEXT,
    ADD COLUMN "sourceDepartment" TEXT,
    ADD COLUMN "departmentId" INTEGER REFERENCES "Department"(id) ON DELETE SET NULL ON UPDATE CASCADE,
    ADD COLUMN active BOOLEAN NOT NULL DEFAULT true,
    ADD CONSTRAINT "EmployeePcAssignment_computerName_key" UNIQUE ("computerName");

INSERT INTO "EmployeePcAssignment"
    ("objectGuid", username, "principalName", "displayName", email, "sourceDepartment", "departmentId", active)
SELECT "objectGuid", username, "principalName", "displayName", email, "sourceDepartment", "departmentId", active
FROM "DirectoryEmployee";

-- Each existing workstation must resolve to one active directory identity.
UPDATE "EmployeePcAssignment" assignment
SET "employeeGuid" = employee."objectGuid", email = employee.email
FROM "DirectoryEmployee" employee
WHERE assignment."computerName" IS NOT NULL AND employee.active
  AND employee.username = assignment.username
  AND NOT EXISTS (
      SELECT 1 FROM "DirectoryEmployee" other
      WHERE other.active AND other.username = employee.username
        AND other."objectGuid" <> employee."objectGuid"
  );

ALTER TABLE "EmployeePcAssignment"
    ADD CONSTRAINT "EmployeePcAssignment_row_check" CHECK (
        ("computerName" IS NULL AND "objectGuid" IS NOT NULL AND "employeeGuid" IS NULL)
        OR ("computerName" IS NOT NULL AND "objectGuid" IS NULL AND "employeeGuid" IS NOT NULL)
    ),
    ADD CONSTRAINT "EmployeePcAssignment_employeeGuid_fkey"
        FOREIGN KEY ("employeeGuid") REFERENCES "EmployeePcAssignment"("objectGuid")
        ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "EmployeePcAssignment_username_active_idx" ON "EmployeePcAssignment"(username, active);
CREATE INDEX "EmployeePcAssignment_principalName_active_idx" ON "EmployeePcAssignment"("principalName", active);
CREATE INDEX "EmployeePcAssignment_employeeGuid_idx" ON "EmployeePcAssignment"("employeeGuid");

ALTER TABLE "User"
    DROP CONSTRAINT "User_directoryGuid_fkey",
    ADD CONSTRAINT "User_directoryGuid_fkey"
        FOREIGN KEY ("directoryGuid") REFERENCES "EmployeePcAssignment"("objectGuid")
        ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE VIEW "DirectoryIdentity" AS
SELECT "objectGuid", username, "principalName", "displayName", email, "sourceDepartment", "departmentId", active
FROM "EmployeePcAssignment"
WHERE "objectGuid" IS NOT NULL;

CREATE OR REPLACE VIEW "DirectoryEmployeeComputer" AS
WITH computer_names AS (
    SELECT "computerAccount", "computerName", department,
           lower(substring(upper("computerName") FROM '^[^-]+-(.+)-(?:L|LN|D|DN)$')) AS account_name
    FROM "DirectoryComputer"
),
ranked_matches AS (
    SELECT c."computerAccount", c."computerName", c.department, e."objectGuid",
           dense_rank() OVER (
               PARTITION BY c."computerAccount"
               ORDER BY (lower(e.username) = c.account_name) DESC
           ) AS match_rank
    FROM computer_names c
    JOIN "DirectoryIdentity" e ON e.active AND (
        lower(e.username) = c.account_name OR split_part(lower(e.username), '.', 1) = c.account_name
    )
),
best_matches AS (
    SELECT *, count(*) OVER (PARTITION BY "computerAccount") AS candidate_count
    FROM ranked_matches
    WHERE match_rank = 1
)
SELECT e.username, e.email, COALESCE(e."sourceDepartment", m.department) AS department, m."computerName", e."objectGuid"
FROM "DirectoryIdentity" e
LEFT JOIN best_matches m ON m."objectGuid" = e."objectGuid" AND m.candidate_count = 1
WHERE e.active;


CREATE OR REPLACE FUNCTION refresh_employee_pc_assignments() RETURNS void
LANGUAGE sql
AS $$
    DELETE FROM "EmployeePcAssignment" WHERE "computerName" IS NOT NULL;
    INSERT INTO "EmployeePcAssignment" (username, department, "computerName", email, "employeeGuid")
    SELECT username, department, "computerName", email, "objectGuid"
    FROM "DirectoryEmployeeComputer"
    WHERE "computerName" IS NOT NULL;
$$;

DROP TABLE "DirectoryEmployee";

COMMIT;
