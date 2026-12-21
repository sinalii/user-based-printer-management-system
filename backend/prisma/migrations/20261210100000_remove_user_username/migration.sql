BEGIN;

LOCK TABLE "User" IN ACCESS EXCLUSIVE MODE;

-- Preserve the existing sign-in name for accounts without a workstation username.

UPDATE "User" SET "printUsername" = username WHERE "printUsername" IS NULL;

CREATE OR REPLACE FUNCTION log_portal_access_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account TEXT;
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    IF ROW(OLD."departmentId", OLD."managerEnabled", OLD.enabled, OLD."requestedDepartmentId")
       IS NOT DISTINCT FROM ROW(NEW."departmentId", NEW."managerEnabled", NEW.enabled, NEW."requestedDepartmentId") THEN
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

CREATE OR REPLACE FUNCTION log_admin_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event TEXT;
  label TEXT;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'Department' THEN
      event := CASE WHEN TG_OP = 'INSERT' THEN 'Department created' ELSE 'Department renamed' END;
      label := NEW.name;
    WHEN 'PrinterQueue' THEN
      event := CASE WHEN TG_OP = 'INSERT' THEN 'Printer registered' ELSE 'Printer updated' END;
      label := NEW.name;
    WHEN 'DepartmentQuota' THEN
      IF TG_OP = 'UPDATE' AND OLD.allocated IS NOT DISTINCT FROM NEW.allocated THEN RETURN NEW; END IF;
      event := 'Quota set'; label := concat((SELECT name FROM "Department" WHERE id = NEW."departmentId"), ' / ', NEW.period);
    WHEN 'QuotaRequest' THEN
      event := 'Quota request ' || NEW.status; label := NEW.id::text;
    WHEN 'PrintPolicy' THEN
      event := CASE WHEN TG_OP = 'INSERT' THEN 'Print policy created' ELSE 'Print policy updated' END;
      label := NEW.name;
  END CASE;
  INSERT INTO "AdminAudit" (action, subject) VALUES (event, label);
  RETURN NEW;
END;
$$;

ALTER TABLE "User" ALTER COLUMN "printUsername" SET NOT NULL, DROP COLUMN username;

COMMIT;
