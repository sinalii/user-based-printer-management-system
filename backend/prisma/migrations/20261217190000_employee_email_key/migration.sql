BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "EmployeePcAssignment", "Employee", "EmployeeOnboardingCode" IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE previous_roster ON COMMIT DROP AS SELECT * FROM "EmployeePrintRoster";
ALTER TABLE "EmployeePcAssignment" ADD COLUMN email text;
UPDATE "EmployeePcAssignment" a SET email=e.email FROM "Employee" e
WHERE a."assignedEmployeeAdGuid"=e."adGuid";
ALTER TABLE "EmployeePcAssignment" ALTER COLUMN email SET NOT NULL;
ALTER TABLE "Employee" ALTER COLUMN email SET NOT NULL;

CREATE OR REPLACE VIEW "EmployeePrintRoster" AS
WITH grouped AS (
  SELECT e.username, e.email,
    CASE WHEN count(DISTINCT lower(nullif(btrim(a.department),'')))=1
      THEN min(nullif(btrim(a.department),'')) END AS department
  FROM "Employee" e JOIN "EmployeePcAssignment" a ON a.email=e.email
  GROUP BY e.username,e.email
)
SELECT g.username, g.email, g.department, d.id AS "departmentId"
FROM grouped g LEFT JOIN LATERAL (
  SELECT min(id) AS id FROM "Department" WHERE lower(btrim(name))=lower(btrim(g.department))
  HAVING count(*)=1
) d ON true;

ALTER TABLE "EmployeePcAssignment" DROP COLUMN "assignedEmployeeAdGuid";
ALTER TABLE "EmployeeOnboardingCode" DROP CONSTRAINT "EmployeeOnboardingCode_email_fkey";
ALTER TABLE "Employee" DROP COLUMN "adGuid", DROP CONSTRAINT "Employee_email_key";
ALTER TABLE "Employee" ADD PRIMARY KEY (email);
ALTER TABLE "EmployeePcAssignment" ADD FOREIGN KEY (email) REFERENCES "Employee"(email)
  ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX "EmployeePcAssignment_email_idx" ON "EmployeePcAssignment"(email);
ALTER TABLE "EmployeeOnboardingCode" ADD FOREIGN KEY (email) REFERENCES "Employee"(email)
  ON UPDATE RESTRICT ON DELETE CASCADE;
DO $$
BEGIN
  IF EXISTS ((SELECT * FROM previous_roster EXCEPT ALL SELECT * FROM "EmployeePrintRoster")
    UNION ALL (SELECT * FROM "EmployeePrintRoster" EXCEPT ALL SELECT * FROM previous_roster)) THEN
    RAISE EXCEPTION 'Employee roster changed while migrating keys';
  END IF;
END $$;
COMMIT;
