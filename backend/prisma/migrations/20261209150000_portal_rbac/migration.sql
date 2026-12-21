BEGIN;

LOCK TABLE "User" IN ACCESS EXCLUSIVE MODE;

CREATE TABLE "Role" (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL
);
CREATE TABLE "Permission" (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  module TEXT NOT NULL
);
CREATE TABLE "UserRole" (
  "userId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "roleId" INTEGER NOT NULL REFERENCES "Role"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "assignedById" INTEGER REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE,
  "assignedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", "roleId")
);
CREATE INDEX "UserRole_roleId_idx" ON "UserRole"("roleId");
CREATE TABLE "RolePermission" (
  "roleId" INTEGER NOT NULL REFERENCES "Role"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "permissionId" INTEGER NOT NULL REFERENCES "Permission"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("roleId", "permissionId")
);
CREATE TABLE "UserDepartmentAccess" (
  "userId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "departmentId" INTEGER NOT NULL REFERENCES "Department"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "accessType" TEXT NOT NULL DEFAULT 'manage' CHECK ("accessType" IN ('manage', 'view')),
  PRIMARY KEY ("userId", "departmentId")
);
CREATE INDEX "UserDepartmentAccess_departmentId_idx" ON "UserDepartmentAccess"("departmentId");

INSERT INTO "Role" (code, name, description) VALUES
 ('admin', 'Administrator', 'Administer company printing and portal access.'),
 ('manager', 'Department Manager', 'Review printing and request quota for assigned departments.'),
 ('employee', 'Employee', 'Review personal print activity and the shared quota for the employee department.'),
 ('executive', 'Executive Viewer', 'Review company-wide printing and reports.');
INSERT INTO "Permission" (code, description, module) VALUES
 ('users.view', 'View portal accounts', 'Access'),
 ('users.edit', 'Create and deactivate directory-linked accounts', 'Access'),
 ('roles.assign', 'Assign roles and department access', 'Access'),
 ('permissions.manage', 'Configure permissions for predefined roles', 'Access'),
 ('managers.review', 'Review manager registration requests', 'Access'),
 ('departments.manage', 'Create and rename departments', 'Administration'),
 ('printers.manage', 'Configure printer queues', 'Administration'),
 ('printers.view', 'View printer activity and availability', 'Printing'),
 ('agents.view', 'View agent connections and observed queue activity', 'Printing'),
 ('policies.manage', 'Configure print policies', 'Administration'),
 ('audit.view', 'View administrative changes', 'Administration'),
 ('quotas.view', 'View shared quota balances within the assigned scope', 'Quotas'),
 ('quotas.manage', 'Set department quotas and decide quota increases', 'Quotas'),
 ('quotas.request', 'Request additional quota for a managed department', 'Quotas'),
 ('printjobs.view_own', 'View personal print activity', 'Printing'),
 ('printjobs.view_department', 'View print activity for assigned departments', 'Printing'),
 ('printjobs.view_all', 'View company-wide print activity', 'Printing'),
 ('reports.view_own', 'View personal print totals', 'Reporting'),
 ('reports.view_department', 'View assigned department print totals', 'Reporting'),
 ('reports.view_all', 'View company-wide print totals', 'Reporting'),
 ('reports.export', 'Export reports within the assigned scope', 'Reporting');

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r CROSS JOIN "Permission" p
WHERE r.code = 'admin'
   OR (r.code = 'manager' AND p.code IN ('quotas.request','quotas.view','printers.view','printjobs.view_department','reports.view_department','reports.export'))
   OR (r.code = 'employee' AND p.code IN ('printjobs.view_own','reports.view_own','quotas.view'))
   OR (r.code = 'executive' AND p.code IN ('quotas.view','printers.view','printjobs.view_all','reports.view_all','reports.export'));

INSERT INTO "UserRole" ("userId", "roleId")
SELECT u.id, r.id FROM "User" u JOIN "Role" r ON r.code = u.role;
INSERT INTO "UserDepartmentAccess" ("userId", "departmentId")
SELECT id, "departmentId" FROM "User" WHERE role = 'manager' AND "departmentId" IS NOT NULL;

ALTER TABLE "User" ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PrintJob" ADD COLUMN "directoryGuid" UUID REFERENCES "DirectoryIdentity"("objectGuid") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "PrintJob_directoryGuid_createdAt_idx" ON "PrintJob"("directoryGuid", "createdAt");

-- Preserve the existing audit for department and manager enablement changes.
DROP TRIGGER manager_audit ON "User";
CREATE FUNCTION log_portal_access_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account TEXT;
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    IF ROW(OLD."departmentId", OLD."managerEnabled", OLD.enabled, OLD."requestedDepartmentId")
       IS NOT DISTINCT FROM ROW(NEW."departmentId", NEW."managerEnabled", NEW.enabled, NEW."requestedDepartmentId") THEN
      RETURN NEW;
    END IF;
    account := NEW.username;
  ELSIF TG_TABLE_NAME = 'RolePermission' THEN
    SELECT code INTO account FROM "Role" WHERE id = COALESCE(NEW."roleId", OLD."roleId");
  ELSE
    SELECT username INTO account FROM "User" WHERE id = COALESCE(NEW."userId", OLD."userId");
  END IF;
  IF account IS NOT NULL THEN
    INSERT INTO "AdminAudit" (action, subject) VALUES (TG_TABLE_NAME || ' ' || lower(TG_OP), account);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER manager_audit AFTER UPDATE OF "departmentId", "managerEnabled", enabled, "requestedDepartmentId" ON "User"
FOR EACH ROW EXECUTE FUNCTION log_portal_access_change();
CREATE TRIGGER user_role_audit AFTER INSERT OR DELETE ON "UserRole"
FOR EACH ROW EXECUTE FUNCTION log_portal_access_change();
CREATE TRIGGER role_permission_audit AFTER INSERT OR DELETE ON "RolePermission"
FOR EACH ROW EXECUTE FUNCTION log_portal_access_change();
CREATE TRIGGER department_access_audit AFTER INSERT OR UPDATE OR DELETE ON "UserDepartmentAccess"
FOR EACH ROW EXECUTE FUNCTION log_portal_access_change();

ALTER TABLE "User" DROP COLUMN role;
COMMIT;

