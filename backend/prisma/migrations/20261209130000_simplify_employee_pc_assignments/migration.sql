BEGIN;

LOCK TABLE "EmployeePcAssignment" IN ACCESS EXCLUSIVE MODE;

DROP VIEW "DirectoryEmployeeComputer";
ALTER VIEW "DirectoryIdentity" RENAME TO "PreviousDirectoryIdentity";

CREATE TABLE "DirectoryIdentity" (
    "objectGuid" UUID PRIMARY KEY,
    username TEXT NOT NULL,
    "principalName" TEXT,
    "displayName" TEXT,
    email TEXT,
    "sourceDepartment" TEXT,
    "departmentId" INTEGER REFERENCES "Department"(id) ON DELETE SET NULL ON UPDATE CASCADE,
    active BOOLEAN NOT NULL DEFAULT true
);

INSERT INTO "DirectoryIdentity"
    ("objectGuid", username, "principalName", "displayName", email, "sourceDepartment", "departmentId", active)
SELECT "objectGuid", username, "principalName", "displayName", email, "sourceDepartment", "departmentId", active
FROM "PreviousDirectoryIdentity";

CREATE INDEX "DirectoryIdentity_username_active_idx" ON "DirectoryIdentity"(username, active);
CREATE INDEX "DirectoryIdentity_principalName_active_idx" ON "DirectoryIdentity"("principalName", active);

ALTER TABLE "User"
    DROP CONSTRAINT "User_directoryGuid_fkey",
    ADD CONSTRAINT "User_directoryGuid_fkey"
        FOREIGN KEY ("directoryGuid") REFERENCES "DirectoryIdentity"("objectGuid")
        ON DELETE RESTRICT ON UPDATE CASCADE;

DROP VIEW "PreviousDirectoryIdentity";

ALTER TABLE "EmployeePcAssignment"
    DROP CONSTRAINT "EmployeePcAssignment_row_check",
    DROP CONSTRAINT "EmployeePcAssignment_employeeGuid_fkey";

DELETE FROM "EmployeePcAssignment" WHERE "computerName" IS NULL;

ALTER TABLE "EmployeePcAssignment"
    DROP CONSTRAINT "EmployeePcAssignment_pkey",
    DROP CONSTRAINT "EmployeePcAssignment_computerName_key",
    DROP COLUMN id,
    DROP COLUMN "objectGuid",
    DROP COLUMN "employeeGuid",
    DROP COLUMN "principalName",
    DROP COLUMN "displayName",
    DROP COLUMN "sourceDepartment",
    DROP COLUMN "departmentId",
    DROP COLUMN active,
    ADD PRIMARY KEY ("computerName");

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
    DELETE FROM "EmployeePcAssignment";
    INSERT INTO "EmployeePcAssignment" ("computerName", username, department, email)
    SELECT "computerName", username, department, email
    FROM "DirectoryEmployeeComputer"
    WHERE "computerName" IS NOT NULL;
$$;

COMMIT;
