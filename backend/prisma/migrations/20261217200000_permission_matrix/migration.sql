-- Read-only matrix of direct grants. Role IDs are defined in src/roles.js.
-- The catalog remains the source of permission IDs, including actions with no grants.
CREATE VIEW public.permissions WITH (security_invoker = true) AS
SELECT p.id, p.code AS permission,
       count(*) FILTER (WHERE rp."roleId" = 1) > 0 AS admin,
       count(*) FILTER (WHERE rp."roleId" = 2) > 0 AS manager,
       count(*) FILTER (WHERE rp."roleId" = 3) > 0 AS employee,
       count(*) FILTER (WHERE rp."roleId" = 4) > 0 AS executive
FROM public."Permission" p
LEFT JOIN public."RolePermission" rp ON rp."permissionId" = p.id
GROUP BY p.id, p.code;
