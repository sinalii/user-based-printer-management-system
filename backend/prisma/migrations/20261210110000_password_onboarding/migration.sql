BEGIN;
ALTER TABLE "User"
  ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "requestedSignupRole" TEXT CHECK ("requestedSignupRole" IN ('employee', 'manager')),
  DROP COLUMN "setupTokenHash",
  DROP COLUMN "setupExpiresAt";
UPDATE "Permission" SET description = 'Review employee and manager account requests'
WHERE code = 'managers.review';
COMMIT;
