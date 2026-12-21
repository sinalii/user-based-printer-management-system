function adminPath(path = "") {
  return "/api/dashboard/admin" + path;
}

function renderAdmin() {
  renderAdminAnalytics();
  adminJobs.refreshFilters();
  quotaEditor.render();
  renderApprovedManagers(adminData.managers);
  renderPrintPolicies(adminData.policies);
  renderSystemSummary(adminData);
  renderDepartments(adminData.departments);
}

function createEmployeeActivity() {
  const dialog = $("employee-log");
  const prev = $("employee-log-prev");
  const next = $("employee-log-next");
  let timer, snapshot, generation = 0, selected, offset;

  async function showPage(start) {
    const employee = selected;
    prev.disabled = next.disabled = true;
    text("employee-log-page", "Loading...");
    try {
      let result;
      if (employee.source === "contribution") {
        const query = new URLSearchParams({
          employeeKey: employee.employeeKey,
          departmentId: employee.departmentId == null ? "" : String(employee.departmentId),
          department: employee.department ?? "",
          offset: String(start),
        });
        result = await request("/api/dashboard/contributions/jobs?" + query);
      } else {
        const query = new URLSearchParams({ employee: employee.employee, period: employee.period, offset: start });
        result = await request(adminPath("/jobs?") + query);
      }
      if (selected !== employee || !dialog.open) return;
      offset = start;
      table("employee-log-jobs", ["Date & Time (SLT)", "Employee", "Printer", "Document", "Department", "Job pages", "Printed", "Decision", "Details"],
        result.jobs.map(job => [displayDate(job.createdAt), job.employeeName || job.owner, job.printer, job.documentName, job.departmentName,
          job.pages, job.printedPages ?? "Unconfirmed", badge(job.decision, decisionLabel[job.decision]), jobDetailsButton(job, { iconOnly: true })]),
        "No jobs recorded for this period.");
      text("employee-log-page", "Page " + (1 + offset / portalConfig.adminPageSize));
      prev.disabled = !offset;
      next.disabled = !result.hasNext;
    } catch (error) {
      if (selected !== employee) return;
      text("employee-log-page", error.message);
      prev.disabled = next.disabled = true;
    }
  }

  function openLog(user, period = "") {
    selected = { ...user, period };
    text("employee-log-title", period === "today" ? "Today\u2019s print jobs" :
      (user.employeeName || user.owner) + " - Print history");
    text("employee-log-summary", period === "today" ? number.format(user.printed) + " pages printed" :
      user.owner + " | " + number.format(user.jobs) + " jobs | " +
      number.format(user.printed) + " pages printed | " + number.format(user.unconfirmed) + " unconfirmed");
    $("employee-log-jobs").replaceChildren();
    dialog.showModal();
    showPage(0);
  }

  prev.addEventListener("click", () => showPage(offset - portalConfig.adminPageSize));
  next.addEventListener("click", () => showPage(offset + portalConfig.adminPageSize));

  function showContribution(user) {
    selected = { ...user, source: "contribution" };
    text("employee-log-title", user.employee + " - Print history this month");
    text("employee-log-summary", (user.department || "Department not recorded") + " | " +
      number.format(user.jobs) + " jobs | " +
      number.format(BigInt(user.printedPages)) + " printed pages");
    $("employee-log-jobs").replaceChildren();
    dialog.showModal();
    showPage(0);
  }

  function render(users) {
    text("recent-activity-count", "Past month | Most recent first | Select an employee for job details");
    const state = JSON.stringify(users);
    if (snapshot === state) return;
    snapshot = state;
    table("admin-recent-jobs", ["Employee", "Username", "Department", "Jobs", "Total pages printed", "Unconfirmed pages", "Latest job (SLT)"],
      users.map(user => {
        const button = element("button", user.employeeName || user.owner, "employee-log-link");
        button.type = "button";
        button.setAttribute("aria-haspopup", "dialog");
        button.addEventListener("click", () => openLog(user));
        return [button, user.owner, user.departmentName, number.format(user.jobs), number.format(user.printed),
          number.format(user.unconfirmed), displayDate(user.createdAt)];
      }), "No print jobs have been recorded.");
    for (const row of $("admin-recent-jobs").querySelectorAll("tbody tr")) {
      row.addEventListener("click", event => {
        if (!event.target.closest("button")) row.querySelector("button").click();
      });
    }
  }

  async function refresh(version) {
    try {
      if (document.hidden || dialog.open) return;
      const users = await request(adminPath("/employee-activity"));
      if (version === generation) render(users);
    } catch (error) {
      if (version === generation) text("recent-activity-count", "Could not refresh activity. " + error.message);
    } finally {
      if (version === generation) timer = setTimeout(() => refresh(version), 15000);
    }
  }

  function update(active) {
    clearTimeout(timer);
    generation++;
    if (active) refresh(generation);
    else {
      selected = snapshot = null;
      if (dialog.open) dialog.close();
      $("admin-recent-jobs").replaceChildren();
      $("employee-log-jobs").replaceChildren();
    }
  }
  update.showToday = printed => openLog({ employee: "", printed }, "today");
  update.showContribution = showContribution;
  return update;
}

function renderApprovedManagers(managers) {
  table("approved-managers", ["Employee", "Username", "Department", "Access", "Roster status", "Manage"],
    managers.map((manager) => [manager.displayName, manager.username, manager.department,
      manager.accountEnabled ? "Enabled" : "Disabled",
      manager.directoryActive === null ? "Unlinked" : manager.directoryActive ? "Active" : "No matched assignment",
      manager.directoryActive === null ? editManager(manager) : portalUserLink()]), "No managers have been approved.");
}

function renderPrintPolicies(policies) {
  table("print-policies", ["Policy", "Maximum pages", "Over-limit decision", "Status", "Action"],
    policies.map((policy) => [policy.name, policy.maxPages, badge(policy.decision),
      policy.enabled ? "Enabled" : "Disabled", hasGrant(dashboard, "policies.manage") ? togglePolicy(policy) : null]), "No print policies have been configured.");
}

function renderSystemSummary({ audit, settings, computers }) {
  table("audit-events", ["Time (SLT)", "Action", "Subject"],
    audit.map((event) => [displayDate(event.createdAt), event.action, event.subject]), "No administrative changes have been recorded.");
  table("system-settings", ["Setting", "Current state"], [
    ["Assigned PCs", number.format(computers.length)],
    ["Authentication", "Work email and portal password"],
    ["Dashboard session cookie", settings.secureCookies ? "HTTPS required" : "Local development mode"],
    ["Windows agents online", dashboard.agents.filter((agent) => agent.online).length + " of " + dashboard.agents.length],
    ["Endpoint integration", "Windows agents observe spooler activity. Physical enforcement requires print-path integration."],
    ["Quota time zone", portalConfig.timeZone],
  ], "");
}

function updateDepartmentForm() {
  const form = $("department-form");
  const disabled = !form.elements.siteId.value;
  form.elements.namedItem("name").disabled = disabled;
  form.querySelector("button").disabled = disabled;
}

function renderDepartments(departments) {
  const site = $("department-form").elements.siteId;
  const previous = site.value;
  site.replaceChildren(new Option("Select a site", ""), ...(adminData.sites ?? []).map(({ id, name }) => new Option(name, id)));
  site.value = previous;
  updateDepartmentForm();
  table("admin-departments", ["Site", "Department", "Printers", "Active employees", "Managers"],
    departments.map((department) => [department.site, hasGrant(dashboard, "departments.manage")
      ? renameEntry({ ...department, name: department.localName }, "/departments/", "Department", true) : department.localName,
    department.printers, department.employees, department.managers]),
    "No departments have been configured.");
  const printer = $("printer-form").elements;
  printerSiteOptions(printer.siteId, printer.siteId.value);
  printerDepartmentOptions(printer.departmentId, printer.siteId, printer.departmentId.value);
  renderPrinterHostSuggestions();
}
