const { roleIds, roleSql, permissionSql } = require("./roles");
const accountAccess = `
  SELECT u.id, u."printUsername" AS username, u."displayName", u."accountEnabled", u."passwordHash", u."workEmail", u."printUsername", u."requestedDepartmentId",
         u."mustChangePassword", u."isSignupPending", u."isEmployeeSignup", u."departmentId",
         (e.email IS NOT NULL) AS "rosterActive",
         CASE WHEN r.id = ${roleIds.employee} THEN COALESCE(u."departmentId", e."departmentId")
              ELSE COALESCE(e."departmentId", u."departmentId") END AS "homeDepartmentId",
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
  if (user.role === "admin") return null;
  const departmentId = user.role === "manager" ? user.departmentId : user.homeDepartmentId;
  return departmentId === null ? [] : [departmentId];
}

const scopedJobs = `($1::int[] IS NULL OR j."departmentId" = ANY($1)
                       OR j."userId" = $2::int)`;

// Only administrators may review employee signups, even with a selected department.
const pendingAccess = `u."accountEnabled" AND (
  (NOT u."isEmployeeSignup" AND u."requestedDepartmentId" IS NOT NULL AND (u."roleId" IS NULL OR u."roleId" = ${roleIds.employee}))
  OR (u."isSignupPending" AND u."roleId" IS NULL AND u."isEmployeeSignup" AND $1::boolean)
)`;

module.exports = { pendingAccess, accountAccess, has, printScope, departmentScope, scopedJobs };
