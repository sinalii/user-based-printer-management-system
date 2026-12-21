BEGIN;

INSERT INTO "Permission" (code, description, module) VALUES
 ('users.create', 'Create new portal accounts', 'Access'),
 ('users.update', 'Update existing portal accounts', 'Access'),
 ('users.deactivate', 'Deactivate portal accounts', 'Access'),
 ('roles.view', 'View predefined roles and their permissions', 'Access'),
 ('departments.view', 'View department information within the assigned scope', 'Administration'),
 ('agents.manage', 'Configure, register and deactivate Print Agents', 'Administration'),
 ('policies.view', 'View configured print policies', 'Administration'),
 ('quotas.history.view', 'View previous department quota periods within the assigned scope', 'Quotas'),
 ('quotas.approve', 'Approve or reject department quota increase requests', 'Quotas'),
 ('audit.export', 'Export administrative audit records', 'Administration'),
 ('system.settings.manage', 'Configure general PMS settings', 'Administration')
ON CONFLICT (code) DO NOTHING;

-- Preserve equivalent access as existing permissions are split.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT old."roleId", next.id
FROM "RolePermission" old
JOIN "Permission" previous ON previous.id = old."permissionId"
JOIN "Permission" next ON (
  (previous.code = 'users.edit' AND next.code IN ('users.create', 'users.update', 'users.deactivate'))
  OR (previous.code = 'quotas.manage' AND next.code = 'quotas.approve')
  OR (previous.code = 'quotas.view' AND next.code IN ('departments.view', 'quotas.history.view'))
)
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r CROSS JOIN "Permission" p
WHERE (r.code = 'admin' AND p.code IN (
 'users.create', 'users.update', 'users.deactivate', 'roles.view', 'departments.view',
 'agents.manage', 'policies.view', 'quotas.history.view', 'quotas.approve', 'audit.export', 'system.settings.manage'
)) OR (r.code = 'employee' AND p.code = 'departments.view')
ON CONFLICT DO NOTHING;

DELETE FROM "RolePermission" rp USING "Permission" p
WHERE rp."permissionId" = p.id AND p.code = 'users.edit';
DELETE FROM "Permission" WHERE code = 'users.edit';

UPDATE "Permission" SET description = 'Set and adjust department quota allocations' WHERE code = 'quotas.manage';

COMMIT;
