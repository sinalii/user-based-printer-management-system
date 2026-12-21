ALTER TABLE "User" ADD COLUMN "managerEnabled" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "PrintPolicy" (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  "maxPages" INTEGER NOT NULL CHECK ("maxPages" > 0),
  decision TEXT NOT NULL CHECK (decision IN ('block', 'hold')),
  enabled BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE "AdminAudit" (
  id SERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION log_admin_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
    WHEN 'User' THEN
      IF OLD.role IS NOT DISTINCT FROM NEW.role AND OLD."departmentId" IS NOT DISTINCT FROM NEW."departmentId"
         AND OLD."managerEnabled" IS NOT DISTINCT FROM NEW."managerEnabled" THEN RETURN NEW; END IF;
      event := 'Manager access updated'; label := NEW.username;
  END CASE;
  INSERT INTO "AdminAudit" (action, subject) VALUES (event, label);
  RETURN NEW;
END;
$$;

CREATE TRIGGER department_audit AFTER INSERT OR UPDATE OF name ON "Department" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
CREATE TRIGGER printer_audit AFTER INSERT OR UPDATE ON "PrinterQueue" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
CREATE TRIGGER quota_audit AFTER INSERT OR UPDATE OF allocated ON "DepartmentQuota" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
CREATE TRIGGER request_audit AFTER INSERT OR UPDATE OF status ON "QuotaRequest" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
CREATE TRIGGER policy_audit AFTER INSERT OR UPDATE ON "PrintPolicy" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
CREATE TRIGGER manager_audit AFTER UPDATE OF role, "departmentId", "managerEnabled" ON "User" FOR EACH ROW EXECUTE FUNCTION log_admin_change();
