function createRoleColumn(role, canManage, updateSaveState) {
  const options = Object.hasOwn(accessData.roleOptions, role.id) && canManage
    ? new Set(accessData.roleOptions[role.id]) : new Set();
  const draft = new Set(role.permissions);
  const controls = [];
  const header = element("div", "", "role-permission-heading");
  header.append(element("span", role.name));
  return { role, options, draft, controls, header, updateSaveState };
}

function roleChanged({ role, draft }) {
  return draft.size !== role.permissions.length || role.permissions.some(code => !draft.has(code));
}

async function saveRolePermissions(columns, save) {
  const changed = columns.filter(roleChanged);
  if (!changed.length) return;
  const summary = changed.map(({ role, draft }) => {
    const changes = accessData.permissions.flatMap(({ code, description }) => {
      if (draft.has(code) === role.permissions.includes(code)) return [];
      return [(draft.has(code) ? "Grant " : "Revoke ") + description];
    });
    const affected = role.accountCount == null ? "" : " (" + role.accountCount + " assigned accounts)";
    return [role.name + affected, ...changes].join("\n");
  });
  if (!window.confirm("Save permission changes?\n\n" + summary.join("\n\n"))) return;

  const saved = [];
  await run(async () => {
    for (const { role, draft, options } of changed) {
      const permissions = [...draft].filter(code => options.has(code));
      try {
        await request(adminPath("/roles/" + encodeURIComponent(role.id) + "/permissions"),
          { method: "PUT", body: { permissions, previousPermissions: role.permissions } });
      } catch (error) {
        const prefix = saved.length ? "Saved " + saved.join(", ") + ". " : "";
        throw Object.assign(new Error(prefix + "Could not save " + role.name + ". " + error.message), { status: error.status });
      }
      role.permissions = [...draft];
      saved.push(role.name);
    }
    text("status", "Permissions saved for " + saved.join(", ") + ".");
  }, "status", [save, ...columns.flatMap(column => column.controls)]);
}

function permissionCell({ options, draft, controls, updateSaveState }, roleName, code, description) {
  const checked = draft.has(code);
  const label = roleName + ": " + description;
  const mark = element("span", "", "role-permission-mark");
  if (!options.has(code)) {
    mark.classList.add("role-permission-locked");
    mark.dataset.checked = String(checked);
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", label + (checked ? " (granted, locked)" : " (unavailable)"));
    mark.title = checked ? "Granted · locked" : "Unavailable for this role";
    return mark;
  }
  const toggle = element("label", "", "role-permission-toggle");
  const input = document.createElement("input");
  Object.assign(input, { type: "checkbox", checked });
  input.setAttribute("aria-label", label);
  mark.setAttribute("aria-hidden", "true");
  input.addEventListener("change", () => {
    if (input.checked) draft.add(code);
    else draft.delete(code);
    updateSaveState();
  });
  controls.push(input);
  toggle.append(input, mark);
  return toggle;
}

function renderRoleMatrix() {
  const canManage = dashboard.permissions.includes("permissions.manage");
  const save = $("save-role-permissions");
  const updateSaveState = () => { save.disabled = !columns.some(roleChanged); };
  const columns = accessData.roles.map(role => createRoleColumn(role, canManage, updateSaveState));
  save.hidden = !columns.some(column => column.options.size);
  updateSaveState();
  save.onclick = async () => {
    await saveRolePermissions(columns, save);
    updateSaveState();
  };
  // Keep hidden grants in the role draft so unrelated edits preserve them.
  const visiblePermissions = accessData.permissions.filter(({ code }) => !code.startsWith("policies."));
  table("role-permission-table", ["Permission", "Access type", ...columns.map(({ header }) => header)],
    visiblePermissions.map(({ code, description, accessType, module }, index, catalog) => {
      const permission = element("div", "", "role-permission-label");
      if (module && module !== catalog[index - 1]?.module) {
        permission.append(element("small", module.toUpperCase()));
      }
      permission.append(element("strong", description), element("small", code));
      const cells = columns.map((column, index) =>
        permissionCell(column, accessData.roles[index].name, code, description));
      return [permission, titleCase(accessType), ...cells];
    }),
    "No permissions are configured.");
}
