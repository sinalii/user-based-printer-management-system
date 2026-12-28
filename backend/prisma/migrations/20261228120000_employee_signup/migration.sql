BEGIN;
UPDATE "User" SET "passwordHash" = 'employee-signup-required'
WHERE "passwordHash" = 'employee-otp-pending';
DROP TABLE "EmployeeOnboardingCode";
COMMIT;
