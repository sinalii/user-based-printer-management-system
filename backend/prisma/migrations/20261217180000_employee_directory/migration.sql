BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "EmployeePcAssignment", "EmployeeOnboardingCode" IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE roster_before ON COMMIT DROP AS SELECT * FROM "EmployeePrintRoster";

CREATE TABLE "Employee" (
  "adGuid" uuid PRIMARY KEY,
  username text NOT NULL UNIQUE CHECK (username = lower(btrim(username)) AND username <> ''),
  email text UNIQUE CHECK (email = lower(btrim(email)) AND email <> '')
);
-- A missing or shared address cannot receive a challenge. Conflicting GUID mappings
-- fail the migration instead of picking a workstation's identity arbitrarily.
INSERT INTO "Employee" ("adGuid", username, email)
SELECT DISTINCT a."assignedEmployeeAdGuid", lower(btrim(a.username)), r.email
FROM "EmployeePcAssignment" a
LEFT JOIN roster_before r ON r.username=lower(btrim(a.username));

ALTER TABLE "EmployeeOnboardingCode"
  ADD CONSTRAINT "EmployeeOnboardingCode_email_fkey" FOREIGN KEY (email)
  REFERENCES "Employee"(email) ON UPDATE RESTRICT ON DELETE CASCADE;
ALTER TABLE "EmployeePcAssignment"
  ALTER COLUMN "assignedEmployeeAdGuid" SET NOT NULL,
  ADD CONSTRAINT "EmployeePcAssignment_assignedEmployeeAdGuid_fkey" FOREIGN KEY ("assignedEmployeeAdGuid")
  REFERENCES "Employee"("adGuid") ON UPDATE RESTRICT ON DELETE RESTRICT;
CREATE INDEX "EmployeePcAssignment_assignedEmployeeAdGuid_idx" ON "EmployeePcAssignment" ("assignedEmployeeAdGuid");

CREATE OR REPLACE VIEW "EmployeePrintRoster" AS
WITH grouped AS (
  SELECT e.username, e.email,
    CASE WHEN count(DISTINCT lower(nullif(btrim(a.department),'')))=1
      THEN min(nullif(btrim(a.department),'')) END AS department
  FROM "Employee" e JOIN "EmployeePcAssignment" a ON a."assignedEmployeeAdGuid"=e."adGuid"
  GROUP BY e."adGuid"
)
SELECT g.username, g.email, g.department, d.id AS "departmentId"
FROM grouped g LEFT JOIN LATERAL (
  SELECT min(id) AS id FROM "Department" WHERE lower(btrim(name))=lower(btrim(g.department))
  HAVING count(*)=1
) d ON true;

DO $$
BEGIN
  IF EXISTS ((SELECT * FROM roster_before EXCEPT ALL SELECT * FROM "EmployeePrintRoster")
    UNION ALL (SELECT * FROM "EmployeePrintRoster" EXCEPT ALL SELECT * FROM roster_before)) THEN
    RAISE EXCEPTION 'Roster changed during normalization. Reconcile directory identities first.';
  END IF;
END $$;
ALTER TABLE "EmployeePcAssignment" DROP COLUMN username, DROP COLUMN email;
COMMIT;
