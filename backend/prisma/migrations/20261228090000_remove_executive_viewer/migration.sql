BEGIN;

-- Keep identities referenced by print jobs, without granting a replacement role.
DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM "User" WHERE "roleId" = 4);
UPDATE "User" SET "roleId" = NULL, "accountEnabled" = false, "passwordHash" = 'disabled',
  "mustChangePassword" = false, "isSignupPending" = false, "requestedDepartmentId" = NULL
WHERE "roleId" = 4;

DELETE FROM "Role" WHERE id = 4;
ALTER TABLE "Permission" DROP COLUMN executive;

CREATE OR REPLACE FUNCTION public.log_permission_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous boolean[] := ARRAY[false,false,false];
  current_grants boolean[] := ARRAY[false,false,false];
BEGIN
  IF TG_OP <> 'INSERT' THEN
    previous := ARRAY[OLD.admin,OLD.manager,OLD.employee];
  END IF;
  IF TG_OP <> 'DELETE' THEN
    current_grants := ARRAY[NEW.admin,NEW.manager,NEW.employee];
  END IF;
  INSERT INTO "AdminAudit" (action,subject)
    SELECT CASE WHEN current_grants[id] THEN 'Permission granted' ELSE 'Permission revoked' END,
           concat(name,' (#',id,') / ',coalesce(NEW.permission,OLD.permission))
    FROM "Role" WHERE previous[id] IS DISTINCT FROM current_grants[id];
  RETURN COALESCE(NEW,OLD);
END $$;

COMMIT;
