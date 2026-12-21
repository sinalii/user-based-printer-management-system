BEGIN;

LOCK TABLE "User" IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER manager_audit ON "User";

WITH suspended AS (
  UPDATE "User" u SET enabled = false
  FROM "Role" r WHERE r.id = u."roleId" AND r.code = 'manager' AND NOT u."managerEnabled"
  RETURNING u.id
)
DELETE FROM "DashboardSession" WHERE "userId" IN (SELECT id FROM suspended);

ALTER TABLE "User" RENAME COLUMN enabled TO "accountEnabled";
ALTER TABLE "User" DROP COLUMN "managerEnabled";

CREATE OR REPLACE FUNCTION log_portal_access_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account TEXT;
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    IF ROW(OLD."departmentId", OLD."accountEnabled", OLD."requestedDepartmentId")
       IS NOT DISTINCT FROM ROW(NEW."departmentId", NEW."accountEnabled", NEW."requestedDepartmentId") THEN
      RETURN NEW;
    END IF;
    account := NEW."printUsername";
  ELSIF TG_TABLE_NAME = 'RolePermission' THEN
    SELECT code INTO account FROM "Role" WHERE id = COALESCE(NEW."roleId", OLD."roleId");
  ELSE
    SELECT "printUsername" INTO account FROM "User" WHERE id = COALESCE(NEW."userId", OLD."userId");
  END IF;
  IF account IS NOT NULL THEN
    INSERT INTO "AdminAudit" (action, subject) VALUES (TG_TABLE_NAME || ' ' || lower(TG_OP), account);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER user_account_audit
AFTER UPDATE OF "departmentId", "accountEnabled", "requestedDepartmentId" ON "User"
FOR EACH ROW EXECUTE FUNCTION log_portal_access_change();

COMMIT;
