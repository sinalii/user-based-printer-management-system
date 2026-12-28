function renderWorkspaceHeader({ manager, employee, executive }) {
  const { username, role } = dashboard;
  const workspace = $("workspace");
  $("sidebar-toggle").hidden = role !== "admin";
  workspace.classList.toggle("manager-workspace", manager);
  workspace.classList.toggle("employee-workspace", employee);
  workspace.classList.toggle("executive-workspace", executive);
  workspace.classList.toggle("single-page-workspace", manager || employee || executive);
  $("manager-hero").hidden = !manager;
  $("employee-hero").hidden = !employee;
  if (employee) text("employee-greeting", "Welcome, " + (dashboard.displayName || username) + ".");
  $("manager-printer-count").hidden = !manager;
  $("manager-quota-context").hidden = !manager;
  $("manager-jobs-count").hidden = !(manager || executive);
  text("quota-summary-title", employee ? "Department Quota Summary" : manager ? "Department Print Quota" : "Active Department Quotas");
  text("print-activity-title", manager ? "Daily Print Activity" : executive ? "Employee Print Activity" : "Recent print jobs");
  text("quota-requests-title", manager ? "Quota Increase Requests" : "Quota Approval Queue");
  $("activity").classList.toggle("dashboard-employee-activity", manager || executive);
  text("username", username);
  text("avatar", username.charAt(0).toUpperCase());
  text("role", roleLabels[role]);
}

function renderNavigation({ admin, manager, employee, executive, canRequest, canApprove, canReviewAccounts }) {
  $("approvals-nav").hidden = !canRequest && !canApprove && !canReviewAccounts;
  $("usage-export").hidden = admin || manager || employee || !canExportUsage(dashboard);
  const profileContainer = document.querySelector(admin ? ".sidebar" : ".page-heading-actions");
  const profile = $("open-profile");
  if (profile.parentElement !== profileContainer) profileContainer.append(profile);
  text("overview-nav", admin ? "Dashboard" : "Overview");
  text("activity-nav", admin ? "Print Jobs" : "Print activity");
  $("activity-nav").hidden = !hasGrant(dashboard, ...jobGrants);
  text("approvals-nav", admin ? "Approvals" : "Quota requests");
  $("workspace-nav").classList.toggle("grouped-nav", admin);
  document.querySelectorAll(".admin-only").forEach((node) => { node.hidden = !admin; });
  $("organisation-hero").hidden = !admin && !executive;
  $("organisation-analytics").hidden = !admin && !executive;
  $("organisation-recent-jobs").hidden = !admin || !hasGrant(dashboard, "printjobs.view_all");
  $("executive-activity-link").hidden = !executive || !hasGrant(dashboard, ...jobGrants);
  $("executive-dept-overview").hidden = !executive || !hasGrant(dashboard, "departments.view");
  for (const [page, codes] of Object.entries(managementPages)) {
    const allowed = hasGrant(dashboard, ...codes);
    const link = document.querySelector('[data-page="' + page + '"]');
    if (link) link.hidden = !allowed;
  }
  const auditSection = $("audit-events").closest("section");
  const auditParent = $(admin ? "audit" : "reports");
  if (auditSection.parentElement !== auditParent) auditParent.append(auditSection);
  $("organisation-audit-link").href = admin ? "#audit" : "#reports";
  document.querySelector('[data-page="audit"]').hidden = !admin || !hasGrant(dashboard, "audit.view");
  const reportsLink = document.querySelector('[data-page="reports"]');
  reportsLink.textContent = admin ? "Reports" : "Reports & Audit";
  if (admin) reportsLink.hidden = !canOpenAdminReports(dashboard);
  document.querySelectorAll(".nav-group").forEach((group) => {
    group.hidden = !Array.from(group.querySelectorAll("a")).some((link) => !link.hidden);
  });
}

function renderPanelAccess({ admin, manager, executive, canApprove, canReviewAccounts, canSeeAllJobs }) {
  for (const id of ["job-period", "job-department", "job-printer"]) {
    $(id).closest("label").hidden = manager || !canSeeAllJobs;
  }
  $("job-next").closest(".pager").hidden = manager || !canSeeAllJobs;
  $("job-observed").hidden = !admin && !manager;
  $("approval-metrics").hidden = !canApprove && !canReviewAccounts;
  $("request-filter").closest("label").hidden = !canApprove;
  $("account-requests").closest("section").hidden = !canReviewAccounts;
  $("approved-managers").closest("section").hidden = !hasGrant(dashboard, "roles.assign") || !hasGrant(dashboard, "users.view");
  $("held-jobs").closest("section").hidden = !canSeeAllJobs;
  $("discovery-controls").hidden = !(dashboard.role === "admin" && hasGrant(dashboard, "printers.manage") && hasGrant(dashboard, "agents.manage"));
  $("department-form").closest("section").hidden = !hasGrant(dashboard, "departments.manage");
  $("policy-form").closest("section").hidden = !hasGrant(dashboard, "policies.manage");
  $("audit-events").closest("section").hidden = !hasGrant(dashboard, "audit.view");
  $("agent-table").closest("section").hidden = !hasGrant(dashboard, "agents.view");
  $("observations").closest("section").hidden = !admin || !hasGrant(dashboard, "agents.view");
  $("quota-history").hidden = admin;
  $("quota-summary").hidden = admin || executive;
  $("printers-panel").hidden = admin || executive || !dashboard.permissions.includes("printers.view");
}

function renderReportLinks() {
  const canExportAll = hasGrant(dashboard, "reports.export") && hasGrant(dashboard, "reports.view_all");
  document.querySelectorAll("#reports a[download]").forEach((link) => {
    const kind = link.getAttribute("href").split("/").at(-1);
    link.hidden = kind === "usage" ? dashboard.role !== "admin" || !canExportUsage(dashboard) :
      kind === "audit" ? !hasGrant(dashboard, "audit.export") :
      !canExportAll || (kind === "quotas" && (!hasGrant(dashboard, "quotas.view") || !hasGrant(dashboard, "quotas.history.view")));
  });
  document.querySelector("#reports .report-links").closest("section").hidden =
    !document.querySelector("#reports .report-links a:not([hidden])");
}

function renderAgents({ admin }) {
  const { agents } = dashboard;
  const status = agent => printerBadge({
    healthy: agent.online && agent.queueHealthy, online: agent.online, everConnected: !!agent.lastSeen,
  });
  const showAgents = !admin && dashboard.permissions.includes("agents.view");
  $("overview-agents-panel").hidden = !showAgents;
  if (showAgents) {
    table("overview-agents", ["Printer", "Host PC", "Connection", "Queue Status", "Last seen (SLT)"],
      agents.map((agent) => [agent.printer, agent.computerName, agent.online ? "Online" : "Offline",
        status(agent),
        displayDate(agent.lastSeen)]), "No print agents are registered for this workspace.");
  }
  if (hasGrant(dashboard, "agents.view")) {
    table("agent-table", ["Agent", "Computer", "Printer", "Status", "Configuration", "Last seen (SLT)"],
      agents.map((agent) => [agent.id, agent.computerName, agent.printer, status(agent),
        agentConfigurationStatus(agent), displayDate(agent.lastSeen)]),
      "No agents are registered.");
  }
}

let queueTimer, queueVersion = 0;

function monitorActiveQueue(active) {
  clearTimeout(queueTimer);
  const version = ++queueVersion;
  $("observations").replaceChildren();
  text("queue-check", "");
  if (!active) return;
  text("observations", "Loading active jobs...");
  async function refreshQueue() {
    try {
      if (document.hidden) return;
      const jobs = await request(adminPath("/active-queue"));
      if (version !== queueVersion) return;
      table("observations", ["Submitted (SLT)", "Printer", "Windows job", "Username", "Submitting PC", "Document", "Queued pages", "Status"],
        jobs.map(job => {
          const status = badge(job.state);
          status.title = job.live ? job.status || "In queue" : "Agent offline or unable to read the queue";
          return [displayDate(job.submittedAt), job.printer, job.windowsJobId, job.owner, job.sourceComputerName,
            documentLabel(job), job.pages, status];
        }), "No active print jobs reported.");
      text("queue-check", "Last checked " + new Date().toLocaleTimeString("en-GB", { timeZone: portalConfig.timeZone }) + " SLT");
    } catch (error) {
      if (version === queueVersion) {
        text("queue-check", "Update failed");
        text("observations", "Could not load active jobs. " + error.message);
      }
    } finally {
      if (version === queueVersion) queueTimer = setTimeout(refreshQueue, 1000);
    }
  }
  refreshQueue();
}

function renderQuotaSummary({ admin, executive }) {
  const { departments, quotas } = dashboard;
  $("quota-form").elements.departmentId.replaceChildren(...(adminData?.departments ?? departments)
    .map(({ id, name }) => new Option(name, id)));
  renderRequestPeriods();
  table("quotas", ["Department", "Period", "Start Date", "End Date", "Quota Usage"],
    quotas.map((quota) => [quota.department, quotaPeriodLabel(quota.period), quota.startDate, quota.endDate,
      quotaUsageBar(quota, quota.department + " quota")]), "No quotas have been configured.");
  $("contribution-panel").hidden = admin || executive || dashboard.totals === null;
  if ($("contribution-panel").hidden) return;
  const rows = dashboard.contributions.map(item => {
    const employee = element("button", item.employee, "employee-log-link");
    employee.type = "button";
    employee.setAttribute("aria-haspopup", "dialog");
    employee.addEventListener("click", () => employeeActivity.showContribution(item));
    return [item.department, employee, number.format(item.jobs), number.format(BigInt(item.printedPages)), number.format(item.unconfirmedJobs ?? 0)];
  });
  table("print-contributions", ["Department", "Employee", "Jobs", "Printed pages", "Unconfirmed jobs"],
    rows, "No print jobs recorded this month.");
  for (const row of $("print-contributions").querySelectorAll("tbody tr")) {
    row.addEventListener("click", event => {
      if (!event.target.closest("button")) row.querySelector("button").click();
    });
  }
}

function renderDepartmentOverview({ manager, employee, executive }) {
  const { printers, departments, quotas, role } = dashboard;
  const today = dayFormat.format(new Date());
  const activeQuotas = quotas.filter((quota) => quotaPlanActive(quota, today));
  const department = departments.find(({ id }) => id === dashboard.managedDepartmentId)?.name ??
    activeQuotas.find((quota) => quota.departmentId === dashboard.managedDepartmentId)?.department;
  if (manager) renderManagerMetrics(department, activeQuotas, today, printers);
  else if (employee) renderEmployeeMetrics(department);
  else if (!executive) {
    metrics("metrics", dashboard.totals ? [["Printed pages this month", number.format(BigInt(dashboard.totals.printedPages)), confirmationDetail(dashboard.totals)]] : []);
  }
  renderActivePlans(activeQuotas);
  renderDepartmentPrinters(printers, role, hasGrant(dashboard, "printjobs.view_department", "printjobs.view_all", "reports.view_department", "reports.view_all"));
}

function renderManagerMetrics(departmentName, activeQuotas, today, printers) {
  text("manager-department-name", departmentName ?? "Your Department");
  const monthly = activeQuotas.find((quota) => quota.departmentId === dashboard.managedDepartmentId && quota.period === today.slice(0, 7));
  const printerCount = number.format(printers.length);
  text("manager-printer-count", printerCount + " assigned " + (printers.length === 1 ? "printer" : "printers"));
  metrics("metrics", [
    ...(hasGrant(dashboard, "printers.view") ? [["Department Printers", printerCount, "Assigned to your department", "printer"]] : []),
    ["Monthly Print Quota", monthly ? number.format(monthly.allocated) : "No active plan", "Shared across department printers", "check"],
    ...(dashboard.totals ? [["Printed pages this month", number.format(BigInt(dashboard.totals.printedPages)), confirmationDetail(dashboard.totals), "printer"]] : []),
    ...(monthly ? [
      ["Quota Used", number.format(monthly.used), "Pages charged to the monthly plan", "chart"],
      ["Remaining Quota", number.format(monthly.allocated - monthly.used - (monthly.reserved ?? 0)), "Pages remaining in the monthly plan", "file"],
    ] : []),
  ]);
}

function renderEmployeeMetrics(department) {
  const totals = dashboard.personalTotals;
  metrics("metrics", [
    ...(totals ? [
      ["My Printed Pages", number.format(BigInt(totals.printedPages)), confirmationDetail(totals), "printer"],
    ] : []),
    ["Department", department ?? (dashboard.managedDepartmentId == null ? "Unassigned" : "Assigned"), "Shared quota department", "building"],
  ]);
}

function renderActivePlans(activeQuotas) {
  const activeBars = activeQuotas.map((quota) => {
    const label = quota.department + " · " + titleCase(quotaPeriodType(quota.period));
    const plan = element("section", "", "quota-active-plan");
    plan.dataset.quotaId = quota.quotaId;
    plan.append(element("h3", label), quotaUsageBar(quota, label));
    return plan;
  });
  $("quota-meter").replaceChildren(...(activeBars.length ? activeBars : [element("p", "No active department quota to display.", "empty")]));
}

function renderDepartmentPrinters(printers, role, showVolume = false) {
  text("printer-panel-title", role === "executive" ? "Company printers" : "Department printers");
  if (role === "manager") {
    table("printers", ["Printer", "Status", ...(showVolume ? ["Printed pages", "Unconfirmed jobs"] : []), "Last used (SLT)"],
      printers.map((printer) => [printer.name,
        printerBadge(printer), ...(showVolume ? [number.format(BigInt(printer.pages)), number.format(printer.unconfirmedJobs ?? 0)] : []),
        printer.lastActivity ? displayDate(printer.lastActivity) : "No recorded use"]),
    "No printers are assigned to this department.");
  } else table("printers", ["Printer", "Jobs", "Printed pages", "Unconfirmed jobs", "Last activity (SLT)", ...(role === "executive" ? ["Availability"] : [])],
    printers.map((printer) => [printer.name, number.format(printer.jobs), number.format(BigInt(printer.pages)), number.format(printer.unconfirmedJobs ?? 0),
      displayDate(printer.lastActivity), ...(role === "executive" ? [printer.healthy ? "Available" : "Unavailable"] : [])]),
    "No printers in this workspace.");
}

function bindReportExports() {
  const dialog = $("report-export");
  let endpoint, active;
  $("workspace").addEventListener("click", event => {
    const link = event.target.closest('a[download][href*="/reports/"]');
    if (!link) return;
    event.preventDefault();
    endpoint = new URL(link.href);
    text("report-export-title", endpoint.pathname.endsWith("/usage") ? "Printing usage" : link.textContent);
    text("report-export-status", "");
    dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) active?.abort();
  });
  dialog.addEventListener("click", async event => {
    const button = event.target.closest(".export-formats button");
    if (!button || active) return;
    const controller = new AbortController();
    active = controller;
    const buttons = dialog.querySelectorAll(".export-formats button");
    buttons.forEach(item => { item.disabled = true; });
    text("report-export-status", "Preparing download...");
    endpoint.searchParams.set("format", button.value);
    try {
      const response = await fetch(endpoint, { signal: controller.signal });
      if (!response.ok) {
        if (response.status === 401) return showAccess();
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not download this report.");
      }
      const file = await response.blob();
      if (!dialog.open || controller.signal.aborted) return;
      const download = document.createElement("a");
      download.href = URL.createObjectURL(file);
      const name = endpoint.pathname.endsWith("/usage") ? "print-usage" : endpoint.pathname.split("/").at(-1);
      download.download = (name === "quotas" ? "budget-quota" : name) + "." + button.value;
      download.click();
      setTimeout(() => URL.revokeObjectURL(download.href), 60000);
      dialog.close();
    } catch (error) {
      if (!controller.signal.aborted) text("report-export-status", error.message);
    } finally {
      active = null;
      buttons.forEach(item => { item.disabled = false; });
    }
  });
}
