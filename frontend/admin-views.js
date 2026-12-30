function buildAdminAnalytics(data, managerCount) {
  const { printerStates, approvals, decisions } = data.analytics;
  const states = new Map(printerStates.map((state) => [state.id, state]));
  const locations = new Map(data.departments.map(d => [d.id, d.site + " / " + d.localName]));
  const printers = data.printers.map(printer => ({
    ...printer, ...states.get(printer.id), location: locations.get(printer.departmentId) ?? "Unassigned",
  }));
  const approvalCounts = Object.fromEntries(approvals.map(({ status, count }) => [status, count]));
  const pending = (approvalCounts.pending ?? 0) + managerCount;
  const printedPages = printers.reduce((total, printer) => total + Number(printer.pages), 0);
  return {
    printers, approvalCounts, pending, printedPages, managerCount,
    assigned: printers.filter((printer) => printer.departmentId != null).length,
    requestCount: approvals.reduce((sum, { count }) => sum + count, 0),
    blocked: decisions.find(({ decision }) => decision === "block")?.count ?? 0,
  };
}

function renderAdminAnalytics(background = false) {
  const summary = buildAdminAnalytics(adminData, managerSignups.length);
  const { printers, pending } = summary;
  if (dashboard.role === "admin") {
    renderAdminOverview(printers, pending);
  }
  renderPrinterAnalytics(summary, background);
  renderHeldJobs();
  renderReportMetrics(summary);
  renderSystemSettings(adminData.analytics, background);
}

function printerActions(printer) {
  const group = element("div", "");
  group.className = "printer-actions";
  const disabled = adminData.discoveries?.find(r => r.queueId === printer.id && r.status === "disabled");
  const reconnect = !printer.canDisconnect && disabled;
  for (const label of [reconnect ? "Reconnect" : "Disconnect", "Delete"]) {
    const button = element("button", label);
    button.type = "button";
    button.disabled = label === "Disconnect" && !printer.canDisconnect;
    button.setAttribute("aria-label", label + " " + printer.name);
    button.onclick = async () => {
      const message = label === "Delete" ? "Remove it from inventory and revoke agent access. Print history will be kept."
        : label === "Reconnect" ? "Resume monitoring on " + disabled.host + "."
        : "Stop monitoring on all linked PCs." + (adminData.discoveries?.some(r => r.queueId === printer.id && r.status === "approved")
          ? "" : " Reconnecting requires provisioning the agent again.");
      if (!confirm(label + " " + printer.name + "?\n\n" + message)) return;
      const path = "/printers/" + encodeURIComponent(printer.id);
      group.inert = true;
      try {
        if (label === "Reconnect") await decidePrinter(disabled, "enable");
        else if (label === "Delete") await request(adminPath(path), { method: "DELETE" });
        else await request(adminPath(path + "/disconnect"), { method: "POST", body: {} });
        await load();
      } catch (error) { alert(error.message); }
      finally { group.inert = false; }
    };
    group.append(button);
  }
  return group;
}

function renderPrinterCosts(printers) {
  const rate = $("page-rate");
  const panel = $("printer-costs");
  panel.hidden = !hasGrant(dashboard, "printjobs.view_all");
  if (panel.hidden) return;
  const top = printers.filter(p => Number(p.printedThisMonth) > 0)
    .sort((a, b) => b.printedThisMonth - a.printedThisMonth || a.name.localeCompare(b.name))
    .slice(0, 5);
  const money = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });
  function update() {
    const price = rate.valueAsNumber;
    table("cost-ranking", ["Printer", "Site and department", "Pages", "Estimated cost"],
      top.map(p => [p.name, p.location, number.format(p.printedThisMonth),
        price > 0 ? money.format(price * p.printedThisMonth) : "Enter a positive rate"]),
      "No pages printed this month.");
  }
  rate.oninput = update;
  update();
}

function renderPrinterAnalytics({ printers, assigned, printedPages }, background) {
  renderPrinterCosts(printers);
  metrics("printer-metrics", [
    ["Registered printers", printers.length], ["Printers assigned to departments", assigned],
    ["Registered agents", dashboard.agents.length],
  ]);
  const manage = dashboard.role === "admin" && hasGrant(dashboard, "printers.manage") && hasGrant(dashboard, "agents.manage");
  table("printer-analytics", ["Name", "Status", "Printer ID", "Site and department", "Windows Queue", "Host PCs", "Registered Agents", "Share of printed pages", ...(manage ? ["Actions"] : [])],
    printers.map((p) => [p.name, printerBadge(p), p.id, p.location, p.windowsQueue, p.hosts, p.registeredAgents,
      printedPages ? Math.round(Number(p.pages) / printedPages * 100) + "%" : null,
      ...(manage ? [printerActions(p)] : [])]), "No printer queues are registered.");
  if (background && $("printer-inventory").querySelector("form[data-editing], form:focus-within, details[open]")) return;
  const registered = printers.filter(p => {
    const bindings = adminData.discoveries?.filter(r => r.queueId === p.id);
    return !bindings?.length || bindings.some(r => ["approved", "disabled"].includes(r.status));
  });
  table("printer-inventory", ["Printer Name", "Status", "Site and department", "Host PC", "Registered Print Agent", "Windows Queue Name", "Action"],
    registered.map((p) => [renameEntry(p, "/printers/", "Printer"), printerBadge(p), printerDepartmentEditor(p, adminData.departments),
      p.hosts, p.registeredAgents, p.windowsQueue, discoveryActions(p)]), "No printer queues are registered.");
  $("printer-inventory").querySelectorAll("tbody tr").forEach((row, index) => {
    row.dataset.printerId = registered[index].id;
  });
}

function renderHeldJobs() {
  const held = dashboard.jobs.filter(({ decision }) => decision === "hold");
  table("held-jobs", ["Job", "Employee", "Printer", "Reason", "Time (SLT)", "Details"],
    held.map((job) => [job.jobId, job.employeeName ?? job.owner, job.printer, job.reason?.replaceAll("_", " "),
      displayDate(job.createdAt), jobDetailsButton(job)]), "No recent print jobs held for review.");
}

function renderReportMetrics({ approvalCounts, managerCount, requestCount, pending, blocked }) {
  metrics("approval-metrics", [
    ["Pending quota requests", approvalCounts.pending ?? 0], ["Approved", approvalCounts.approved ?? 0],
    ["Rejected", approvalCounts.rejected ?? 0], ["Pending account requests", managerCount],
  ]);
  metrics("report-metrics", [
    ["Pages printed", number.format(BigInt(adminData.totals.pages)), confirmationDetail(adminData.totals)], ["Blocked jobs", number.format(BigInt(adminData.totals.blocked))],
    ["Quota requests", number.format(requestCount)],
    ["Recent audit events", number.format(adminData.audit.length)],
  ]);
  detailsList("server-settings", [
    ["Print server", location.host],
    ["Blocked decisions in the last 30 days", blocked],
    ["Pending approval notifications", pending],
  ]);
}

function renderSystemSettings({ sync, configuration }, background) {
  table("directory-health", ["Started (SLT)", "Finished (SLT)", "Directory sync", "Computers", "Result"],
    sync.map((run) => [run.status === "queued" ? null : displayDate(run.startedAt), displayDate(run.finishedAt),
      titleCase(run.status), run.computerCount, run.error]),
    "No directory synchronization runs have been recorded.");
  $("sync-now").disabled = sync.some((run) => run.status === "running" || run.status === "queued");
  const settingsForm = $("system-settings-form");
  if (background && (settingsForm.dataset.editing || settingsForm.matches(":focus-within"))) return;
  delete settingsForm.dataset.editing;
  const canManageSettings = dashboard.permissions.includes("system.settings.manage");
  settingsForm.hidden = !canManageSettings;
  settingsForm.elements.directorySyncEnabled.value = String(configuration.directorySyncEnabled);
  settingsForm.elements.directorySyncIntervalMinutes.value = configuration.directorySyncIntervalMinutes ?? "";
  settingsForm.elements.notificationsEnabled.value = String(configuration.notificationsEnabled);
  settingsForm.elements.operationalNote.value = configuration.operationalNote ?? "";
}

function createPrinterDetails() {
  const printerFields = ["windowsQueue"];
  let selectedPrinterId;
  const dialog = $("printer-details");

  function printerEditor(printer) {
    const button = element("button", "", "job-details-icon");
    button.title = "Edit details";
    button.setAttribute("aria-label", "Edit details for " + printer.name);
    button.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M15 5l4 4M3 21l5-1L21 7a2.83 2.83 0 0 0-4-4L4 16z"/>
    </svg>`;
    button.type = "button";
    button.addEventListener("click", () => {
      selectedPrinterId = printer.id;
      text("printer-detail-heading", "Printer Details · " + printer.name);
      text("printer-detail-status", "");
      const form = $("printer-details-form");
      for (const field of printerFields) form.elements[field].value = printer[field] ?? "";
      dialog.showModal();
    });
    return button;
  }

  $("close-printer-details").addEventListener("click", () => dialog.close());
  submit("printer-details-form", "printer-detail-status", async (body) => {
    await request(adminPath("/printers/" + encodeURIComponent(selectedPrinterId) + "/details"), { method: "PUT", body });
    dialog.close();
    await load();
    text("status", "Printer details saved.");
  });

  return { button: printerEditor };
}

function bindAdminViews() {
  submit("system-settings-form", "status", async (body) => {
    await request(adminPath("/settings"), {
      method: "PUT", body: {
        directorySyncEnabled: body.directorySyncEnabled === "true",
        directorySyncIntervalMinutes: body.directorySyncIntervalMinutes ? Number(body.directorySyncIntervalMinutes) : null,
        notificationsEnabled: body.notificationsEnabled === "true",
        operationalNote: body.operationalNote,
      },
    });
    await load();
    text("status", "System settings saved.");
  });
  $("sync-now").addEventListener("click", () => run(async () => {
    await request(adminPath("/directory-sync"), { method: "POST", body: {} });
    await load();
    text("status", "Directory sync queued. Refresh to see the result.");
  }, "status"));
}
