function createRoleColumn(role, canManage) {
  const options = Object.hasOwn(accessData.roleOptions, role.id) && canManage
    ? new Set(accessData.roleOptions[role.id]) : new Set();
  const draft = new Set(role.permissions);
  const controls = [];
  const header = element("div", "", "role-permission-heading");
  header.append(element("span", role.name));
  if (!options.size) return { options, draft, header };

  const save = element("button", "Save", "role-permission-save");
  save.type = "button";
  save.disabled = true;
  save.setAttribute("aria-label", "Save " + role.name + " permissions");
  const updateSaveState = () => {
    save.disabled = draft.size === role.permissions.length && role.permissions.every((code) => draft.has(code));
  };
  save.addEventListener("click", async () => {
    const changes = accessData.permissions.flatMap(({ code, description }) => {
      if (draft.has(code) === role.permissions.includes(code)) return [];
      return [(draft.has(code) ? "Grant " : "Revoke ") + description];
    });
    const affected = role.accountCount == null ? "" : " (" + role.accountCount + " assigned accounts)";
    if (!window.confirm("Update " + role.name + affected + "?\n\n" + changes.join("\n"))) return;
    controls.forEach((input) => { input.disabled = true; });
    await run(async () => {
      const permissions = [...draft].filter((code) => options.has(code));
      await request(adminPath("/roles/" + encodeURIComponent(role.id) + "/permissions"),
        { method: "PUT", body: { permissions, previousPermissions: role.permissions } });
      role.permissions = [...draft];
      text("status", role.name + " permissions saved.");
    }, "status", [save]);
    controls.forEach((input) => { input.disabled = false; });
    updateSaveState();
  });
  header.append(save);
  return { options, draft, controls, header, updateSaveState };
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
  const columns = accessData.roles.map((role) => createRoleColumn(role, canManage));
  table("role-permission-table", ["Permission", "Access type", ...columns.map(({ header }) => header)],
    accessData.permissions.map(({ code, description, accessType, module }, index, catalog) => {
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
