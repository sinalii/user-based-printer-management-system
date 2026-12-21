BEGIN;

ALTER TABLE "User" ALTER COLUMN "departmentId" DROP NOT NULL;
UPDATE "User" SET "departmentId" = NULL WHERE role = 'admin';

ALTER TABLE "User"
  ADD CONSTRAINT "User_role_department_check" CHECK (
    (role IS NULL AND "departmentId" IS NULL)
    OR (role IS NOT DISTINCT FROM 'admin' AND "departmentId" IS NULL)
    OR (role IS NOT DISTINCT FROM 'manager' AND "departmentId" IS NOT NULL)
  ),
  DROP COLUMN "inviteHash",
  DROP COLUMN "accessTokenHash";

CREATE UNIQUE INDEX "User_single_admin_idx" ON "User"(role) WHERE role = 'admin';

COMMIT;
