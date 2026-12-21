BEGIN;

CREATE TABLE "EmployeeOnboardingCode" (
  email TEXT PRIMARY KEY,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5)
);

-- Unapproved employee requests now establish email ownership before choosing a password.
UPDATE "User" u
SET "requestedSignupRole" = NULL, "passwordHash" = 'employee-otp-pending', "managerRequestedAt" = NULL
WHERE u."requestedSignupRole" = 'employee'
  AND NOT EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."userId" = u.id);

-- Employees who have yet to replace a temporary password now use email verification.
WITH converted AS (
  UPDATE "User" u
  SET "passwordHash" = 'employee-otp-pending', "mustChangePassword" = false
  WHERE (u."mustChangePassword" OR u."passwordHash" = 'disabled')
    AND EXISTS (SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r.id = ur."roleId"
                WHERE ur."userId" = u.id AND r.code = 'employee')
    AND NOT EXISTS (SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r.id = ur."roleId"
                    WHERE ur."userId" = u.id AND r.code <> 'employee')
  RETURNING id
)
DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM converted);

UPDATE "Permission" SET description = 'Review manager account and department-access requests'
WHERE code = 'managers.review';

COMMIT;
