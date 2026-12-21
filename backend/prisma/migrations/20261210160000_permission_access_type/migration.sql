BEGIN;

ALTER TABLE "Permission" ADD COLUMN "accessType" TEXT;

UPDATE "Permission" SET "accessType" = 'view'
WHERE code IN (
  'agents.view', 'audit.export', 'audit.view', 'departments.view',
  'policies.view', 'printers.view', 'printjobs.view_all',
  'printjobs.view_department', 'printjobs.view_own', 'quotas.history.view',
  'quotas.view', 'reports.export', 'reports.view_all', 'reports.view_department',
  'reports.view_own', 'roles.view', 'users.view'
);

UPDATE "Permission" SET "accessType" = 'manage'
WHERE code IN (
  'agents.manage', 'departments.manage', 'managers.review', 'permissions.manage',
  'policies.manage', 'printers.manage', 'quotas.approve', 'quotas.manage',
  'quotas.request', 'roles.assign', 'system.settings.manage',
  'users.create', 'users.deactivate', 'users.update'
);

ALTER TABLE "Permission"
  ALTER COLUMN "accessType" SET NOT NULL,
  ADD CONSTRAINT "Permission_accessType_check" CHECK ("accessType" IN ('view', 'manage'));

COMMIT;
