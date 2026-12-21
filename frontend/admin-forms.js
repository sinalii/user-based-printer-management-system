function adminForm(input, label, save) {
  const form = element("form", "", "admin-inline");
  const button = element("button", label);
  form.append(input, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(save, "status", [button]);
  });
  return form;
}

function editManager(manager) {
  const department = document.createElement("select");
  department.setAttribute("aria-label", "Department for " + manager.username);
  department.append(...adminData.departments.map(({ id, name }) =>
    new Option(name, id, false, id === manager.departmentId)));
  const enabled = document.createElement("select");
  enabled.setAttribute("aria-label", "Access for " + manager.username);
  enabled.append(new Option("Enabled", "true", false, manager.accountEnabled),
    new Option("Disabled", "false", false, !manager.accountEnabled));
  const fields = element("div", "", "admin-inline");
  fields.append(department, enabled);
  return adminForm(fields, "Save", async () => {
    await request(adminPath("/managers/" + manager.id), {
      method: "PUT", body: { departmentId: Number(department.value), accountEnabled: enabled.value === "true" },
    });
    await load();
    text("status", "Manager access updated.");
  });
}

function renameEntry(entry, path, label, editFirst = false) {
  const name = document.createElement("input");
  name.required = true;
  name.maxLength = 120;
  name.value = entry.name;
  name.setAttribute("aria-label", label + " name for " + entry.name);
  const form = adminForm(name, "Save", async () => {
    if (name.readOnly) return;
    await request(adminPath(path + encodeURIComponent(entry.id)), { method: "PATCH", body: { name: name.value } });
    await load();
    text("status", label + " name saved.");
  });
  if (editFirst) {
    const save = form.querySelector("button");
    const edit = element("button", "Edit");
    edit.type = "button";
    name.readOnly = true;
    save.hidden = true;
    form.append(edit);
    edit.addEventListener("click", () => {
      name.readOnly = false;
      edit.hidden = true;
      save.hidden = false;
      name.focus();
      name.select();
    });
  }
  return form;
}

function printerSiteOptions(site, selected) {
  site.replaceChildren(new Option("Select site", ""),
    ...(adminData.sites ?? []).map(({ id, name }) => new Option(name, id)));
  site.value = selected || "";
}

function printerDepartmentOptions(select, site, departmentId) {
  const choices = adminData.departments.filter(d => d.siteId === Number(site.value));
  const prompt = !site.value ? "Select site first" : choices.length ? "Select department" : "No departments at this site";
  select.replaceChildren(new Option(prompt, ""),
    ...choices.map(d => new Option(d.localName, d.id)));
  select.disabled = !site.value;
  select.value = choices.some(d => d.id === Number(departmentId)) ? departmentId : "";
}

function printerDepartmentEditor(printer, departments) {
  const site = document.createElement("select");
  const select = document.createElement("select");
  site.required = select.required = true;
  site.setAttribute("aria-label", "Site for " + printer.name);
  select.setAttribute("aria-label", "Department for " + printer.name);
  printerSiteOptions(site, departments.find(d => d.id === printer.departmentId)?.siteId);
  printerDepartmentOptions(select, site, printer.departmentId);
  site.addEventListener("change", () => printerDepartmentOptions(select, site));
  const fields = element("div", "", "admin-inline");
  fields.append(site, select);
  return adminForm(fields, "Save", async () => {
    await request(adminPath("/printers/" + encodeURIComponent(printer.id) + "/department"), {
      method: "PUT", body: { siteId: Number(site.value), departmentId: Number(select.value) },
    });
    await load();
    text("status", "Printer department saved.");
  });
}

function togglePolicy(policy) {
  const button = element("button", policy.enabled ? "Disable" : "Enable");
  button.type = "button";
  button.addEventListener("click", () => run(async () => {
    await request(adminPath("/policies/" + policy.id), { method: "PATCH", body: { enabled: !policy.enabled } });
    await load();
    text("status", "Print policy updated.");
  }, "status", [button]));
  return button;
}

function portalUserLink() {
  const link = element("a", "Users & Access");
  link.href = "#users";
  return link;
}

function renderPrinterHostSuggestions() {
  const departmentId = $("printer-form").elements.departmentId.value;
  const department = adminData?.departments.find(({ id }) => String(id) === departmentId);
  const hosts = department ? adminData.computers.filter((pc) =>
    pc.departmentId === department.id) : [];
  $("printer-host-suggestions").replaceChildren(...hosts.map(({ computerName }) => new Option(computerName, computerName)));
}

function bindAdminForms() {
  $("department-form").elements.siteId.addEventListener("change", updateDepartmentForm);
  submit("department-form", "status", async ({ name, siteId }, form) => {
    await request(adminPath("/departments"), { method: "POST", body: { name, siteId: Number(siteId) } });
    form.reset();
    await load();
    text("status", "Department added.");
  });
  const printer = $("printer-form").elements;
  printer.siteId.addEventListener("change", () => {
    printerDepartmentOptions(printer.departmentId, printer.siteId);
    printer.computerName.value = "";
    renderPrinterHostSuggestions();
  });
  printer.departmentId.addEventListener("change", () => {
    printer.computerName.value = "";
    renderPrinterHostSuggestions();
  });
  submit("printer-form", "status", async ({ name, siteId, departmentId, computerName, agentId, windowsQueue }, form) => {
    const registration = await request(adminPath("/printers/registration"), {
      method: "POST", body: { name, siteId: Number(siteId), departmentId: Number(departmentId), computerName, agentId, windowsQueue },
    });
    form.reset();
    renderPrinterHostSuggestions();
    $("registered-agent-id").value = registration.agentId;
    $("registered-agent-token").value = registration.agentToken;
    $("printer-agent-credentials").showModal();
    $("registered-agent-token").select();
    await load();
  });
  $("printer-agent-credentials").addEventListener("close", () => { $("registered-agent-token").value = ""; });
  submit("policy-form", "status", async ({ name, maxPages, decision }, form) => {
    await request(adminPath("/policies"), { method: "POST", body: { name, maxPages: Number(maxPages), decision } });
    form.reset();
    await load();
    text("status", "Print policy created.");
  });
}
