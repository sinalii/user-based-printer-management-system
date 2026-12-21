BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "Role", "RolePermission", "Permission" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT array_agg(id ORDER BY id) FROM "Role") IS DISTINCT FROM ARRAY[1,2,3,4] THEN
    RAISE EXCEPTION 'Verify the four predefined role IDs before converting permissions';
  END IF;
END $$;

DROP VIEW public.permissions;
ALTER TABLE "Permission" RENAME COLUMN code TO permission;
ALTER TABLE "Permission" RENAME CONSTRAINT "Permission_code_key" TO "Permission_permission_key";
ALTER TABLE "Permission"
  ADD COLUMN admin boolean NOT NULL DEFAULT false,
  ADD COLUMN manager boolean NOT NULL DEFAULT false,
  ADD COLUMN employee boolean NOT NULL DEFAULT false,
  ADD COLUMN executive boolean NOT NULL DEFAULT false;
UPDATE "Permission" p SET
  admin = EXISTS (SELECT FROM "RolePermission" WHERE "roleId"=1 AND "permissionId"=p.id),
  manager = EXISTS (SELECT FROM "RolePermission" WHERE "roleId"=2 AND "permissionId"=p.id),
  employee = EXISTS (SELECT FROM "RolePermission" WHERE "roleId"=3 AND "permissionId"=p.id),
  executive = EXISTS (SELECT FROM "RolePermission" WHERE "roleId"=4 AND "permissionId"=p.id);

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM "Permission" p CROSS JOIN "Role" r
    LEFT JOIN "RolePermission" rp ON rp."roleId"=r.id AND rp."permissionId"=p.id
    WHERE (ARRAY[p.admin,p.manager,p.employee,p.executive])[r.id]
      IS DISTINCT FROM (rp."permissionId" IS NOT NULL)
  ) THEN RAISE EXCEPTION 'Permission conversion mismatch'; END IF;
END $$;
DROP TABLE "RolePermission";
ALTER TABLE "Permission" DROP COLUMN description, DROP COLUMN module, DROP COLUMN "accessType";

CREATE OR REPLACE FUNCTION public.log_portal_access_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD."departmentId",OLD."accountEnabled",OLD."requestedDepartmentId")
    IS DISTINCT FROM ROW(NEW."departmentId",NEW."accountEnabled",NEW."requestedDepartmentId") THEN
    INSERT INTO "AdminAudit" (action,subject) VALUES ('User update',NEW."printUsername");
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.log_permission_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous boolean[] := ARRAY[false,false,false,false];
  current_grants boolean[] := ARRAY[false,false,false,false];
BEGIN
  IF TG_OP <> 'INSERT' THEN
    previous := ARRAY[OLD.admin,OLD.manager,OLD.employee,OLD.executive];
  END IF;
  IF TG_OP <> 'DELETE' THEN
    current_grants := ARRAY[NEW.admin,NEW.manager,NEW.employee,NEW.executive];
  END IF;
  INSERT INTO "AdminAudit" (action,subject)
    SELECT CASE WHEN current_grants[id] THEN 'Permission granted' ELSE 'Permission revoked' END,
           concat(name,' (#',id,') / ',coalesce(NEW.permission,OLD.permission))
    FROM "Role" WHERE previous[id] IS DISTINCT FROM current_grants[id];
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER permission_audit AFTER INSERT OR UPDATE OR DELETE ON "Permission"
  FOR EACH ROW EXECUTE FUNCTION public.log_permission_change();
COMMIT;
