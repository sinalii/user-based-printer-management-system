BEGIN;
ALTER TABLE "User" ADD COLUMN "isEmployeeSignup" boolean NOT NULL DEFAULT false;
UPDATE "User" SET "isEmployeeSignup" = true
WHERE "isSignupPending" AND "requestedDepartmentId" IS NULL;
COMMIT;
