// Stable primary keys verified by the role_primary_key migration. Names are editable labels.
const roleIds = Object.freeze({ admin: 1, manager: 2, employee: 3, executive: 4 });
const roleForId = (id) => Object.keys(roleIds).find(role => roleIds[role] === id);

// Preserve dashboard workflow labels without relying on the display name.
const roleSql = 'CASE r.id ' + Object.entries(roleIds)
  .map(([role, id]) => `WHEN ${id} THEN '${role}'`).join(' ') + ' END';

// Only fixed application role names may be used as column identifiers.
const permissionSql = 'CASE r.id ' + Object.entries(roleIds)
  .map(([role, id]) => `WHEN ${id} THEN p."${role}"`).join(' ') + ' ELSE false END';

module.exports = { roleIds, roleForId, roleSql, permissionSql };
