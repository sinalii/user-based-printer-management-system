BEGIN;

LOCK TABLE "User", "UserDepartmentAccess" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "User" u
    JOIN "Role" r ON r.id = u."roleId" AND r.code = 'manager'
    LEFT JOIN "UserDepartmentAccess" a ON a."userId" = u.id
    GROUP BY u.id, u."departmentId"
    HAVING u."departmentId" IS NULL
       OR count(a."departmentId") <> 1
       OR count(*) FILTER (WHERE a."departmentId" = u."departmentId" AND a."accessType" = 'manage') <> 1
  ) OR EXISTS (
    SELECT 1 FROM "UserDepartmentAccess" a
    JOIN "User" u ON u.id = a."userId"
    LEFT JOIN "Role" r ON r.id = u."roleId"
    WHERE r.code IS DISTINCT FROM 'manager'
  ) THEN
    RAISE EXCEPTION 'Resolve department grants that do not match one manager account department before dropping UserDepartmentAccess';
  END IF;
END
$$;

DROP TABLE "UserDepartmentAccess";

COMMIT;
