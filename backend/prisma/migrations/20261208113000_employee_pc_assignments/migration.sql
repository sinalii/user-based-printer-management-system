CREATE TABLE IF NOT EXISTS "EmployeePcAssignment" (
    "computerName" TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    department TEXT
);

CREATE OR REPLACE FUNCTION refresh_employee_pc_assignments() RETURNS void
LANGUAGE sql
AS $$
    DELETE FROM "EmployeePcAssignment";
    INSERT INTO "EmployeePcAssignment" (username, department, "computerName")
    SELECT username, department, "computerName"
    FROM "DirectoryEmployeeComputer"
    WHERE "computerName" IS NOT NULL;
$$;

SELECT refresh_employee_pc_assignments();
