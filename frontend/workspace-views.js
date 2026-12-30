function renderWorkspaceHeader({ manager, employee }) {
  const { username, role } = dashboard;
  const workspace = $("workspace");
  $("sidebar-toggle").hidden = employee;
  $("sidebar-toggle").setAttribute("aria-controls", manager ? "manager-nav" : "workspace-nav");
  $("manager-nav").hidden = !manager;
  $("workspace-nav").hidden = manager;
  workspace.classList.toggle("manager-workspace", manager);
  workspace.classList.toggle("employee-workspace", employee);
  workspace.classList.toggle("single-page-workspace", manager || employee);
  $("manager-hero").hidden = !manager;
  const week = $("department-week");
  week.hidden = !manager || !dashboard.departmentWeek?.length;
  week.innerHTML = week.hidden ? "" : overviewDashboard.weeklyUsage(dashboard.departmentWeek);
  $("employee-hero").hidden = !employee;
  if (employee) text("employee-greeting", "Welcome, " + (dashboard.displayName || username) + ".");
  $("manager-quota-context").hidden = !manager;
  $("manager-jobs-count").hidden = !(manager);
  text("quota-summary-title", employee ? "Department Quota Summary" : manager ? "Department Print Quota" : "Active Department Quotas");
  text("print-activity-title", manager ? "Daily Print Activity" : "Recent print jobs");
  text("quota-requests-title", manager ? "Quota Increase Requests" : "Quota Approval Queue");
  $("activity").classList.toggle("dashboard-employee-activity", manager);
  text("username", username);
  text("avatar", username.charAt(0).toUpperCase());
  text("role", roleLabels[role]);
}

function renderNavigation({ admin, manager, employee, canRequest, canApprove, canReviewAccounts }) {
  $("approvals-nav").hidden = !canRequest && !canApprove && !canReviewAccounts;
  $("usage-export").hidden = admin || manager || employee || !canExportUsage(dashboard);
  const profileContainer = document.querySelector(admin || manager ? ".sidebar" : ".page-heading-actions");
  const profile = $("open-profile");
  if (profile.parentElement !== profileContainer) profileContainer.append(profile);
  text("overview-nav", admin ? "Dashboard" : "Overview");
  text("activity-nav", admin ? "Print Jobs" : "Print activity");
  $("activity-nav").hidden = !hasGrant(dashboard, ...jobGrants);
  text("approvals-nav", admin ? "Approvals" : "Quota requests");
  $("workspace-nav").classList.toggle("grouped-nav", admin);
  document.querySelectorAll(".admin-only").forEach((node) => { node.hidden = !admin; });
  $("organisation-hero").hidden = !admin;
  $("organisation-analytics").hidden = !admin;
  $("overview-dashboard").hidden = true;
  $("organisation-recent-jobs").hidden = !admin || !hasGrant(dashboard, "printjobs.view_all");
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

function renderPanelAccess({ admin, manager, canApprove, canReviewAccounts, canSeeAllJobs }) {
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
  $("audit-events").closest("section").hidden = !hasGrant(dashboard, "audit.view");
  $("agent-table").closest("section").hidden = !hasGrant(dashboard, "agents.view");
  $("observations").closest("section").hidden = !admin || !hasGrant(dashboard, "agents.view");
  $("quota-history").hidden = admin;
  $("quota-summary").hidden = admin;
  $("printers-panel").hidden = admin || !dashboard.permissions.includes("printers.view");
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
        agentConfigurationStatus(agent), lastSeenCell(agent.lastSeen)]),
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

function contributionChart(users, plan) {
  const quota = Number(plan?.allocated) || 0;
  const peak = Math.max(1, quota, ...users.map(user => Number(user.printedPages)));
  const chart = element("section", "", "contribution-chart");
  const department = users[0].department || plan?.department || "Unassigned";
  const limit = plan ? "Department quota: " + number.format(quota) + " pages" : "No active monthly quota";
  chart.append(element("h3", department), element("p", limit, "secondary"));
  if (overMonthlyQuota(plan)) chart.append(element("p", monthlyWarning(plan), "above-monthly"));

  const graph = element("div", "", "contribution-graph");
  const axis = element("div", "", "contribution-axis");
  const plot = element("div", "", "contribution-plot");
  const grid = element("div", "", "contribution-grid");
  axis.style.width = (number.format(peak).length + 2) + "ch";
  plot.style.setProperty("--columns-width", users.length * 9 + "rem");
  const divisions = Math.min(4, peak);
  for (let i = 0; i <= divisions; i++) {
    const value = Math.round(peak * i / divisions);
    const tick = element("span", number.format(value));
    const line = element("span", "");
    tick.style.bottom = line.style.bottom = 100 * value / peak + "%";
    axis.append(tick);
    grid.append(line);
  }
  if (quota > 0) {
    const marker = element("span", "", "quota-line");
    marker.style.bottom = 100 * quota / peak + "%";
    grid.append(marker);
  }
  plot.append(grid);
  for (const user of users) {
    const pages = Number(user.printedPages);
    const column = element("button", "", "contribution-user");
    column.type = "button";
    column.setAttribute("aria-haspopup", "dialog");
    column.addEventListener("click", () => employeeActivity.showContribution(user));
    const track = element("span", "", "contribution-track");
    const bar = element("span", "", "contribution-bar");
    bar.style.height = 100 * pages / peak + "%";
    if (pages > 0) bar.style.minHeight = "2px";
    bar.append(element("strong", number.format(pages) + (pages === 1 ? " page" : " pages")));
    track.append(bar);
    column.append(track, element("span", user.employee || user.username || "Unknown user"));
    if (quota > 0) {
      const percent = 100 * pages / quota;
      const share = percent > 0 && percent < 0.01 ? "<0.01" : number.format(Number(percent.toFixed(2)));
      column.append(element("small", share + "% of quota"));
    }
    column.append(element("small", number.format(user.jobs) + (Number(user.jobs) === 1 ? " job" : " jobs") +
      " · " + number.format(user.blockedJobs ?? 0) + " blocked"));
    plot.append(column);
  }
  graph.append(axis, plot);
  chart.append(graph);
  return chart;
}

function renderQuotaSummary({ admin, manager }, background = false) {
  const { departments, quotas } = dashboard;
  if (!background) {
    $("quota-form").elements.departmentId.replaceChildren(...(adminData?.departments ?? departments)
      .map(({ id, name }) => new Option(name, id)));
  }
  if (!$("request-dialog").open) renderRequestPeriods();
  table("quotas", ["Department", "Period", "Start Date", "End Date", "Quota Usage"],
    quotas.map((quota) => [quota.department, quotaPeriodLabel(quota.period), quota.startDate, quota.endDate,
      quotaUsageBar(quota, quota.department + " quota")]), "No quotas have been configured.");
  $("contribution-panel").hidden = admin || dashboard.totals === null;
  if ($("contribution-panel").hidden) return;
  const contributions = manager
    ? [...dashboard.contributions].sort((a, b) => b.printedPages - a.printedPages)
    : dashboard.contributions;
  const today = dayFormat.format(new Date());
  const monthlyLimits = new Map(quotas
    .filter(q => q.period === today.slice(0, 7) && quotaPlanActive(q, today))
    .map(q => [q.departmentId, q]));
  if (manager) {
    const groups = new Map();
    for (const user of contributions) {
      if (!groups.has(user.departmentId)) groups.set(user.departmentId, []);
      groups.get(user.departmentId).push(user);
    }
    const charts = Array.from(groups, ([id, users]) => contributionChart(users, monthlyLimits.get(id)));
    $("print-contributions").replaceChildren(...(charts.length ? charts :
      [element("p", "No print jobs recorded this month.", "empty")]));
    return;
  }
  const rows = contributions.map(item => {
    const employee = element("button", item.employee, "employee-log-link");
    employee.type = "button";
    employee.setAttribute("aria-haspopup", "dialog");
    employee.addEventListener("click", () => employeeActivity.showContribution(item));
    const plan = monthlyLimits.get(item.departmentId);
    const pages = element("span", number.format(BigInt(item.printedPages)));
    if (overMonthlyQuota(plan)) {
      pages.classList.add("above-monthly");
      pages.title = "Department usage is " + monthlyWarning(plan);
    }
    return [item.department, employee, number.format(item.jobs), pages, number.format(item.unconfirmedJobs ?? 0)];
  });
  table("print-contributions", ["Department", "Employee", "Jobs",
    "Printed pages", "Unconfirmed jobs"],
    rows, "No print jobs recorded this month.");
  for (const row of $("print-contributions").querySelectorAll("tbody tr")) {
    row.addEventListener("click", event => {
      if (!event.target.closest("button")) row.querySelector("button").click();
    });
  }
}

function renderDepartmentOverview({ manager }) {
  const { printers, departments, quotas, role } = dashboard;
  const today = dayFormat.format(new Date());
  const activeQuotas = quotas.filter((quota) => quotaPlanActive(quota, today));
  const over = activeQuotas.some(q => q.departmentId === dashboard.managedDepartmentId && overMonthlyQuota(q));
  const department = departments.find(({ id }) => id === dashboard.managedDepartmentId)?.name ??
    activeQuotas.find((quota) => quota.departmentId === dashboard.managedDepartmentId)?.department;
  if (manager) renderManagerMetrics(department, activeQuotas, today, printers);
  else {
    metrics("metrics", dashboard.totals ? [["Printed pages this month", number.format(BigInt(dashboard.totals.printedPages)), confirmationDetail(dashboard.totals)]] : []);
  }
  const health = $("manager-printer-health");
  health.replaceChildren();
  if (manager && printers.length && hasGrant(dashboard, "printers.view")) {
    const counts = {};
    for (const printer of printers) {
      const state = printerStatus(printer);
      counts[state] = (counts[state] ?? 0) + 1;
    }
    const states = Object.entries(printerStatuses).filter(([key]) => counts[key])
      .map(([key, [label, color]]) => [label, counts[key], color]);
    health.append(managerRing(number.format(counts.available ?? 0), "Available", states, states.length > 1));
  }
  renderActivePlans(activeQuotas, manager);
  const showVolume = hasGrant(dashboard, "printjobs.view_department", "printjobs.view_all", "reports.view_department", "reports.view_all");
  renderDepartmentPrinters(printers, role, showVolume);
  $("printers").classList.toggle("above-monthly", manager && over && showVolume);
}

function renderManagerMetrics(departmentName, activeQuotas, today, printers) {
  text("manager-department-name", departmentName ?? "Your Department");
  const monthly = activeQuotas.find((quota) => quota.departmentId === dashboard.managedDepartmentId && quota.period === today.slice(0, 7));
  const printerCount = number.format(printers.length);
  metrics("metrics", [
    ...(hasGrant(dashboard, "printers.view") ? [["Department Printers", printerCount, "Assigned to your department", "printer"]] : []),
    ["Monthly Print Quota", monthly ? number.format(monthly.allocated) : "No active plan", "Shared across department printers", "check"],
    ...(dashboard.totals ? [["Printed pages this month", number.format(BigInt(dashboard.totals.printedPages)), confirmationDetail(dashboard.totals), "printer", null, overMonthlyQuota(monthly)]] : []),
    ...(monthly ? [
      ["Quota Used", number.format(monthly.used), overMonthlyQuota(monthly) ? monthlyWarning(monthly) : "Pages charged to the monthly plan", "chart", null, overMonthlyQuota(monthly)],
      ["Remaining Quota", number.format(monthly.allocated - monthly.used - (monthly.reserved ?? 0)), "Pages remaining in the monthly plan", "file"],
    ] : []),
  ]);
}

function employeeQuotaChart(plan) {
  const mine = plan.personalPages == null ? null : Number(plan.personalPages);
  const used = Number(plan.used);
  const reserved = Number(plan.reserved);
  const remaining = plan.allocated - used - reserved;
  const over = overMonthlyQuota(plan);
  const segments = mine == null ? [["Department used", used, over ? "#ac2039" : "#16836e"]] : [
    ["My pages", mine, over ? "#ac2039" : "#175dc2"],
    ["Rest of my department", Math.max(0, used - mine), over ? "#dc6374" : "#16836e"],
  ];
  const showShare = mine != null && used > 0;
  const chart = managerRing(showShare ? number.format(100 * mine / used) + "%" : number.format(mine ?? used),
    showShare ? "My share of usage" : mine == null ? "Used pages" : "My pages", [
    ...segments, ["Reserved", reserved, "#e58316"], ["Remaining", Math.max(0, remaining), "#cddff9"],
  ]);
  if (over) {
    chart.classList.add("above-monthly");
    chart.append(element("strong", monthlyWarning(plan), "manager-over-limit"));
  }
  if (remaining < 0) chart.append(element("strong", number.format(-remaining) + " pages over limit", "manager-over-limit"));
  return chart;
}

function renderEmployeeOverview() {
  const { personalTotals: totals, quotas, department } = dashboard;
  const monthly = quotas.find(q => q.periodType === "monthly");
  const cards = [];
  const addChart = (heading, description, chart) => {
    const card = element("section", "", "card");
    card.append(element("h2", heading), element("p", description, "secondary"), chart);
    cards.push(card);
  };
  metrics("metrics", [
    ["Department", department ?? "Unassigned", "Shared print quota", "building"],
    ...(totals ? [
      ["My printed pages", number.format(BigInt(totals.printedPages)), "This month", "printer", null, overMonthlyQuota(monthly)],
    ] : []),
    ...(monthly ? [["Department usage", number.format(monthly.used) + " / " + number.format(monthly.allocated),
      "Monthly quota in pages", "chart", null, overMonthlyQuota(monthly)]] : []),
  ]);
  if (totals) {
    const zeroPages = totals.jobs - totals.printed - totals.blocked - totals.held;
    addChart("My print jobs", "Job outcomes this month", managerRing(number.format(BigInt(totals.printedPages)), "Printed pages", [
      ["Printed", totals.printed, "#175dc2"], ["Blocked", totals.blocked, "#b42338"],
      ["Held", totals.held, "#e58316"], ["0 pages recorded", zeroPages, "#94a3b8"],
    ]));
  }
  for (const plan of [...quotas].sort((a, b) => Number(b === monthly) - Number(a === monthly))) {
    const share = plan.allocated > 0 && plan.personalPages != null
      ? "You used " + number.format(100 * Number(plan.personalPages) / plan.allocated) + "% of the " + number.format(plan.allocated) + "-page quota"
      : number.format(plan.allocated) + " pages allocated";
    addChart(titleCase(plan.periodType) + " department quota", share, employeeQuotaChart(plan));
  }
  if (!quotas.length && hasGrant(dashboard, "quotas.view")) {
    addChart("Department quota", department ?? "No department assigned",
      element("p", "No active quota to compare against.", "empty"));
  }
  $("employee-charts").replaceChildren(...cards);
}

function managerRing(value, caption, entries, showCounts = true) {
  const chart = element("div", "", "manager-chart");
  const ring = element("div", "", "dashboard-ring");
  drawDashboardRing(ring, value, caption, entries.map(([, count, color]) => [color, count]));
  const legend = element("ul", "", "dashboard-legend");
  for (const [label, count, color] of entries) {
    const item = element("li", label);
    item.style.setProperty("--legend-color", color);
    if (showCounts) item.append(element("strong", number.format(count)));
    legend.append(item);
  }
  chart.append(ring, legend);
  return chart;
}

function managerQuotaChart(quota) {
  const used = Number(quota.used);
  const reserved = Number(quota.reserved ?? 0);
  const remaining = quota.allocated - used - reserved;
  const over = overMonthlyQuota(quota);
  const chart = managerRing(Number((100 * (used + reserved) / quota.allocated).toFixed(2)) + "%", "Used + reserved", [
    ["Used", used, over ? "#b42338" : "var(--brand)"],
    ["Reserved", reserved, "#e58316"],
    ["Remaining", Math.max(0, remaining), "#cddff9"],
  ]);
  if (over) {
    chart.classList.add("above-monthly");
    chart.append(element("strong", monthlyWarning(quota), "manager-over-limit"));
  }
  if (remaining < 0) chart.append(element("strong", number.format(-remaining) + " pages over limit", "manager-over-limit"));
  return chart;
}

function renderActivePlans(activeQuotas, manager) {
  const activeBars = activeQuotas.map((quota) => {
    const label = quota.department + " · " + titleCase(quotaPeriodType(quota.period));
    const plan = element("section", "", "quota-active-plan");
    plan.dataset.quotaId = quota.quotaId;
    if (manager && quotaPeriodType(quota.period) === "monthly" && quota.allocated > 0) {
      plan.append(element("h3", label + " · " + number.format(quota.allocated) + " pages"), managerQuotaChart(quota));
    } else {
      plan.append(element("h3", label), quotaUsageBar(quota, label));
    }
    return plan;
  });
  $("quota-meter").replaceChildren(...(activeBars.length ? activeBars : [element("p", "No active department quota to display.", "empty")]));
}

function renderDepartmentPrinters(printers, role, showVolume = false) {
  text("printer-panel-title", "Department printers");
  if (role === "manager") {
    table("printers", ["Printer", "Status", ...(showVolume ? ["Printed pages", "Blocked jobs"] : []), "Last used (SLT)"],
      printers.map((printer) => [printer.name,
        printerBadge(printer), ...(showVolume ? [number.format(BigInt(printer.pages)), number.format(printer.blockedJobs ?? 0)] : []),
        printer.lastActivity ? displayDate(printer.lastActivity) : "No recorded use"]),
    "No printers are assigned to this department.");
  } else table("printers", ["Printer", "Jobs", "Printed pages", "Unconfirmed jobs", "Last activity (SLT)"],
    printers.map((printer) => [printer.name, number.format(printer.jobs), number.format(BigInt(printer.pages)), number.format(printer.unconfirmedJobs ?? 0),
      displayDate(printer.lastActivity)]),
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
