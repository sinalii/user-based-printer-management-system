BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "Role" IN ACCESS EXCLUSIVE MODE;

-- These IDs drive the predefined account workflows in src/roles.js.
DO $$
BEGIN
  IF (SELECT array_agg(code ORDER BY id) FROM "Role") IS DISTINCT FROM
       ARRAY['admin','manager','employee','executive'] OR
     (SELECT array_agg(id ORDER BY id) FROM "Role") IS DISTINCT FROM ARRAY[1,2,3,4] THEN
    RAISE EXCEPTION 'Unexpected role IDs. Verify the predefined roles before changing authorization.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.log_user_role_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."roleId" IS NOT DISTINCT FROM OLD."roleId" THEN
    RETURN NEW;
  END IF;
  IF NEW."roleId" IS NOT NULL THEN
    INSERT INTO "AdminAudit" (action, subject)
      SELECT 'Account role set', concat(NEW."printUsername", ' / ', name, ' (#', id, ')')
      FROM "Role" WHERE id = NEW."roleId";
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO "AdminAudit" (action, subject) VALUES ('Account role removed', NEW."printUsername");
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.log_portal_access_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE account text;
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    IF ROW(OLD."departmentId", OLD."accountEnabled", OLD."requestedDepartmentId")
       IS NOT DISTINCT FROM ROW(NEW."departmentId", NEW."accountEnabled", NEW."requestedDepartmentId") THEN
      RETURN NEW;
    END IF;
    account := NEW."printUsername";
  ELSIF TG_TABLE_NAME = 'RolePermission' THEN
    SELECT concat(name, ' (#', id, ')') INTO account FROM "Role"
      WHERE id = COALESCE(NEW."roleId", OLD."roleId");
  ELSE
    SELECT "printUsername" INTO account FROM "User" WHERE id = COALESCE(NEW."userId", OLD."userId");
  END IF;
  IF account IS NOT NULL THEN
    INSERT INTO "AdminAudit" (action, subject) VALUES (TG_TABLE_NAME || ' ' || lower(TG_OP), account);
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

ALTER TABLE "Role" DROP COLUMN code, DROP COLUMN description;
COMMIT;
