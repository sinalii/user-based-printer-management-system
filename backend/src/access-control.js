const { roleSql, permissionSql } = require("./roles");
const accountAccess = `
  SELECT u.id, u."printUsername" AS username, u."displayName", u."accountEnabled", u."passwordHash", u."workEmail", u."printUsername", u."requestedDepartmentId",
         u."mustChangePassword", u."isSignupPending", u."departmentId",
         (e.email IS NOT NULL) AS "rosterActive",
         COALESCE(e."departmentId", u."departmentId") AS "homeDepartmentId",
         r.id AS "roleId", ${roleSql} AS "assignedRole",
         ${roleSql} AS role,
         ARRAY(SELECT p.permission FROM "Permission" p WHERE ${permissionSql}) AS permissions
  FROM "User" u LEFT JOIN "Role" r ON r.id = u."roleId"
  LEFT JOIN "EmployeePrintRoster" e ON e.username = u."printUsername" AND e.email = u."workEmail"`;

const has = (user, permission) => user?.permissions.includes(permission) ?? false;

function printScope(user, module = "printjobs") {
  if (has(user, module + ".view_all")) return [null, null];
  const departmentId = user.role === "employee" ? user.homeDepartmentId : user.departmentId;
  return [
    has(user, module + ".view_department") && departmentId != null ? [departmentId] : [],
    has(user, module + ".view_own") ? user.id : null,
  ];
}

function departmentScope(user) {
  if (user.role === "admin" || user.role === "executive") return null;
  const departmentId = user.role === "manager" ? user.departmentId : user.homeDepartmentId;
  return departmentId === null ? [] : [departmentId];
}

const scopedJobs = `($1::int[] IS NULL OR j."departmentId" = ANY($1)
                       OR j."userId" = $2::int)`;

module.exports = { accountAccess, has, printScope, departmentScope, scopedJobs };
