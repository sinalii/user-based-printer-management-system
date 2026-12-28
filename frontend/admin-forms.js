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

function bindAdminForms() {
  $("department-form").elements.siteId.addEventListener("change", updateDepartmentForm);
  submit("department-form", "status", async ({ name, siteId }, form) => {
    await request(adminPath("/departments"), { method: "POST", body: { name, siteId: Number(siteId) } });
    form.reset();
    await load();
    text("status", "Department added.");
  });
  bindDiscovery();
  submit("policy-form", "status", async ({ name, maxPages, decision }, form) => {
    await request(adminPath("/policies"), { method: "POST", body: { name, maxPages: Number(maxPages), decision } });
    form.reset();
    await load();
    text("status", "Print policy created.");
  });
}

let printerTab;
function selectPrinterTab(tab) {
  printerTab = tab;
  for (const key of ["pending", "registered", "rejected"]) {
    $(key + "-section").hidden = key !== tab || !hasGrant(dashboard, "printers.manage", "agents.manage");
    $("show-" + key).classList.toggle("primary", key === tab);
  }
}

function renderDiscovery() {
  text("download-agent", adminData.lanInstaller ? "Download LAN agent" : "Download Windows agent");
  const entries = adminData.discoveries ?? [];
  const pending = entries.filter(r => r.status === "pending");
  const rejected = entries.filter(r => ["rejected","revoked"].includes(r.status));
  text("show-pending", "Pending approvals (" + pending.length + ")");
  text("show-rejected", "Rejected / revoked (" + rejected.length + ")");
  function rows(list) {
    return list.map(r => {
      const actions = element("div", "");
      if (r.status === "pending") {
        const review = element("button", "Review");
        review.onclick = () => reviewPrinter(r);
        actions.append(review);
      } else actions.append(discoveryButton(r, "restore"));
      if (r.history.length) actions.append(discoveryHistory(r));
      return [r.host, r.ip, r.queue || "No local printers", r.driver, r.port, displayDate(r.seen), actions];
    });
  }
  const columns = ["Host PC", "IP address", "Windows queue", "Driver", "Port", "Last seen", "Actions"];
  table("pending-printers", columns, rows(pending), "No installations awaiting approval.");
  table("rejected-printers", columns, rows(rejected), "No rejected or revoked installations.");
  selectPrinterTab($("discovery-controls").hidden ? "registered" : printerTab || (pending.length ? "pending" : "registered"));
}

function discoveryHistory(r) {
  const details = element("details", "");
  details.append(element("summary", "History"), element("p", r.installation));
  for (const event of r.history) details.append(element("p", displayDate(event.at) + " ? " + event.action + " ? User " + event.user));
  return details;
}

function discoveryActions(p) {
  const r = adminData.discoveries?.find(item => item.queueId === p.id && ["approved","disabled"].includes(item.status));
  if (!r) return adminData.discoveries?.some(item => item.queueId === p.id) ? "Revoked" : printerDetails.button(p);
  const actions = element("div", "");
  actions.append(discoveryButton(r, r.status === "approved" ? "disable" : "enable"),
    discoveryButton(r, "revoke"), discoveryHistory(r));
  return actions;
}

async function decidePrinter(r, action, body = {}) {
  return request(adminPath("/discoveries/" + r.id), { method: "POST", body: { action, ...body } });
}

function discoveryButton(r, action) {
  const button = element("button", titleCase(action));
  button.onclick = async () => {
    if (!confirm(titleCase(action) + " " + r.queue + " on " + r.host + "?")) return;
    button.disabled = true;
    try {
      await decidePrinter(r, action);
      await load();
      text("discovery-status", "Request updated.");
    } catch (error) { text("discovery-status", error.message); }
    finally { button.disabled = false; }
  };
  return button;
}

function reviewPrinter(r) {
  const form = $("printer-form");
  form.reset();
  form.dataset.id = r.id;
  text("review-error", "");
  text("review-host", [r.host, r.ip, "Agent " + r.version, displayDate(r.installed), r.installation,
    r.queue || "No local printers. Future queues require separate approval.", r.driver, r.port].filter(Boolean).join(" ? "));
  $("review-assignment").hidden = $("review-assignment").disabled = !r.queue;
  $("replace-warning").hidden = !r.existing;
  form.elements.replace.required = r.existing;
  form.elements.namedItem("name").value = r.queue.slice(0,120);
  printerSiteOptions(form.elements.siteId);
  printerDepartmentOptions(form.elements.departmentId, form.elements.siteId);
  const more = $("review-more");
  more.replaceChildren();
  const siblings = adminData.discoveries.filter(other => other.installation === r.installation &&
    other.id !== r.id && other.status === "pending" && other.queue && !other.existing);
  if (siblings.length && !r.existing) {
    more.append(element("p", "Also approve these queues on this PC for the same department"));
    for (const other of siblings) {
      const label = element("label", "");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = other.id;
      label.append(input, " " + other.queue + " ? " + other.port);
      more.append(label);
    }
  }
  $("printer-review").showModal();
}

function bindDiscovery() {
  for (const tab of ["pending","registered","rejected"])
    $("show-" + tab).onclick = () => selectPrinterTab(tab);
  $("refresh-discovery").onclick = () => load();
  const form = $("printer-form");
  const fields = form.elements;
  fields.siteId.addEventListener("change", () => printerDepartmentOptions(fields.departmentId, fields.siteId));
  $("cancel-review").onclick = () => $("printer-review").close();
  async function review(action) {
    const buttons = form.querySelectorAll("button");
    buttons.forEach(b => b.disabled = true);
    try {
      const assignment = { siteId: Number(fields.siteId.value), departmentId: Number(fields.departmentId.value) };
      const extra = action === "approve" ? Array.from($("review-more").querySelectorAll("input:checked"),
        input => adminData.discoveries.find(d => d.id === input.value)) : [];
      await decidePrinter(form.dataset, action, { ...assignment, name: fields.namedItem("name").value, replace: fields.replace.checked });
      const failed = [];
      for (const item of extra) {
        try { await decidePrinter(item, action, { ...assignment, name: item.queue.slice(0,120) }); }
        catch { failed.push(item.queue); }
      }
      text("discovery-status", failed.length ? "Review separately ? " + failed.join(", ") : "Request updated.");
      $("printer-review").close();
      await load();
    } catch (error) { text("review-error", error.message); }
    finally { buttons.forEach(b => b.disabled = false); }
  }
  $("reject-review").onclick = () => review("reject");
  form.onsubmit = event => { event.preventDefault(); review("approve"); };
}
