function renderAdminOverview(printers, pending) {
  const { today, activity, departmentUsage } = adminData.analytics;
  const executive = dashboard.role === "executive";
  const showPrinters = hasGrant(dashboard, "printers.view", "printers.manage");
  const showVolume = hasGrant(dashboard, "printjobs.view_all");
  const showQuota = hasGrant(dashboard, "quotas.view", "quotas.manage");
  const showPending = hasGrant(dashboard, "quotas.approve") || (executive && showQuota);
  const counts = Object.fromEntries(Object.keys(printerStatuses).map(key => [key, 0]));
  for (const printer of printers) counts[printerStatus(printer)]++;
  const { available: healthy, unmonitored } = counts;
  const attention = printers.length - healthy - unmonitored;
  const health = { counts, healthy, unmonitored, attention, total: printers.length };
  renderOverviewHeader({ executive, showPrinters, showQuota, showVolume, showPending }, health, today, pending);
  renderQueueHealth(health);
  renderQuotaUtilization(activity, executive);
  if (executive) {
    const pagesByDepartment = new Map(departmentUsage.map(row => [row.department, row]));
    table("executive-dept-table", ["Department", "Printers", "Printed pages (30 days)", "Unconfirmed jobs (30 days)"],
      adminData.departments.map(({ name, printers }) => [
        name, showPrinters ? number.format(Number(printers)) : null,
        showVolume ? number.format(BigInt(pagesByDepartment.get(name)?.pages ?? 0)) : null,
        showVolume ? number.format(Number(pagesByDepartment.get(name)?.unconfirmedJobs ?? 0)) : null,
      ]), "No departments have been configured.");
  }
  renderPrintVolume(activity);
  renderTodayMetrics(today, showVolume);
  renderOperationalInsights(today, pending, health);
  renderRecentAudit(executive);
  renderDailyUsage(departmentUsage);
}

function renderOverviewHeader(access, health, today, pending) {
  const { executive, showPrinters, showQuota, showVolume, showPending } = access;
  const { healthy, unmonitored, attention, total } = health;
  const hour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: portalConfig.timeZone, hour: "numeric", hourCycle: "h23",
  }).format(new Date()));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  text("admin-greeting", greeting + ", " + dashboard.username);
  text("admin-queue-health", number.format(healthy) + " of " + number.format(total) + " queues healthy");
  $("admin-queue-health").hidden = !showPrinters;
  $("organisation-printer-status").hidden = !showPrinters;
  $("organisation-quota-section").hidden = !showQuota;
  $("organisation-volume").hidden = !showVolume;
  $("organisation-daily-activity").hidden = !showVolume;
  const todayRow = $("organisation-today-row");
  todayRow.classList.toggle("dashboard-three", executive);
  todayRow.classList.toggle("dashboard-two", !executive);
  $("executive-dept-overview").hidden = !executive || !hasGrant(dashboard, "departments.view");
  metrics("metrics", [
    ...(showPrinters ? [
      ["Total Printers", number.format(total), "Registered queues"],
      ["Available / Unmonitored / Attention", [healthy, unmonitored, attention].map((count) => number.format(count)).join(" / "), "Reported queue status"],
    ] : []),
    ...(showVolume ? [["Pages Printed Today", number.format(BigInt(today.printed ?? 0)), confirmationDetail(today)]] : []),
    ...(showPending ? [["Pending Approvals", number.format(pending), executive && !hasGrant(dashboard, "managers.review") ?
      "Quota requests" : "Quota and account requests"]] : []),
  ]);
}

function renderQueueHealth({ counts, total }) {
  const states = Object.entries(printerStatuses)
    .filter(([key]) => key !== "unmonitored" || counts[key])
    .map(([key, [label, color]]) => [label, counts[key], color]);
  dashboardRing("printer-status-ring", number.format(total), "Registered queues",
    states.map(([, count, color]) => [color, count]));
  $("printer-status-legend").replaceChildren(...states.map(([label, count, color]) => {
    const item = element("li", label + " " + number.format(count));
    item.style.setProperty("--legend-color", color);
    return item;
  }));
}

function quotaTotals(plans) {
  return plans.reduce((total, quota) => {
    total.observedPages += Number(quota.observedPages ?? 0);
    total.used += Number(quota.used);
    total.reserved += Number(quota.reserved ?? 0);
    total.allocated += Number(quota.allocated);
    return total;
  }, { observedPages: 0, used: 0, allocated: 0, reserved: 0 });
}

// A single job can count against multiple limits. Keep their balances separate.
function activeQuotaGroups(plans, today) {
  const active = plans.filter((plan) => quotaPlanActive(plan, today));
  return ["monthly", "weekly", "daily"].flatMap((type) => {
    const matching = active.filter((plan) => plan.periodType === type);
    return matching.length ? [{ type, totals: quotaTotals(matching) }] : [];
  });
}

function renderQuotaUtilization(activity, executive) {
  const today = activity.at(-1)?.day ?? dayFormat.format(new Date());
  const quotaDisplay = $("quota-utilization-detail");
  text("quota-window", executive ? "This month" : "Active plans");
  if (!executive) {
    const groups = activeQuotaGroups(dashboard.quotas, today);
    quotaDisplay.replaceChildren();
    for (const { type, totals } of groups) {
      quotaDisplay.append(element("strong", titleCase(type)), quotaUsageBar(totals, type + " quota"));
    }
    if (!groups.length) quotaDisplay.append(element("p", "No active quota plans.", "empty"));
    return;
  }
  const monthly = dashboard.quotas.filter(({ period }) => period === today.slice(0, 7));
  const { used, reserved, allocated: allowance } = quotaTotals(monthly);
  if (monthly.length) {
    const ring = element("div", "", "dashboard-ring executive-quota-ring");
    const caption = element("p", number.format(Math.abs(allowance - used - reserved)) +
      (used + reserved > allowance ? " pages over limit" : " pages remaining"), "dashboard-caption");
    quotaDisplay.replaceChildren(ring, caption);
    if (reserved) quotaDisplay.append(element("p", number.format(reserved) + " pages reserved", "secondary"));
    drawDashboardRing(ring, number.format(used), "of " + number.format(allowance) + " pages used", [
      [used > allowance ? "var(--queue-attention)" : "var(--brand)", Math.min(used, allowance)],
      ["var(--soft)", Math.max(0, allowance - used)],
    ]);
  } else {
    quotaDisplay.replaceChildren(element("p", "No monthly quotas configured.", "empty"));
  }
}

function renderTodayMetrics(today, showVolume) {
  $("dashboard-today-metrics").closest("section").hidden = !showVolume;
  metrics("dashboard-today-metrics", [
    ["Observed jobs", number.format(today.jobs)], dashboard.role === "admin"
      ? ["Total pages printed", number.format(BigInt(today.printed ?? 0)), confirmationDetail(today), "chart", () => employeeActivity.showToday(today.printed)]
      : ["Printed pages", number.format(BigInt(today.printed ?? 0)), confirmationDetail(today)],
    ["Blocked jobs", number.format(today.blocked)], ["Held jobs", number.format(today.held)],
  ]);
}

function renderOperationalInsights(today, pending, { attention, total }) {
  const insights = [
    [today.blocked, "Blocked jobs today", "Review enforcement decisions", "#activity"],
    [today.quotaExceptions, "Quota exceptions today", "Review quota plans", hasGrant(dashboard, "quotas.manage") ? "#quota" : null],
    [pending, "Pending approvals", "Quota requests awaiting review", hasGrant(dashboard, "quotas.approve", "managers.review") ? "#requests" : null],
    [attention, "Queues needing attention", "Agents without a recent healthy check-in", hasGrant(dashboard, "agents.view", "printers.manage") ? "#analytics" : null],
  ].filter(([count]) => count > 0);
  $("operational-insights").replaceChildren(...(insights.length ? insights.map(([count, label, action, href]) => {
    const detail = element(href ? "a" : "span", action);
    if (href) detail.href = href;
    const item = element("li", "");
    item.append(element("strong", label + " · " + number.format(count)), detail);
    return item;
  }) : [element("li", total ? "No current operational alerts." : "Register a printer to begin monitoring.")]));
}

function renderRecentAudit(executive) {
  const canSeeAudit = hasGrant(dashboard, "audit.view");
  const enforceOnly = executive && !canSeeAudit;
  text("organisation-audit-title", enforceOnly ? "Recent Enforcement Decisions" : "Recent Enforcement & Audit");
  $("organisation-audit-link").hidden = !canSeeAudit;
  const recentEvents = enforceOnly ? dashboard.jobs.filter(({ decision }) => decision !== "allow").slice(0, portalConfig.overviewLimit).map((job) => ({
    action: (decisionLabel[job.decision] ?? titleCase(job.decision)) + " · " + job.jobId,
    subject: [job.printer, job.reason?.replaceAll("_", " ")].filter(Boolean).join(" · "),
    createdAt: job.createdAt,
  })) : adminData.audit.slice(0, portalConfig.overviewLimit);
  const auditItems = recentEvents.map((event) => {
    const item = element("li", "");
    item.append(element("strong", event.action), element("span", [event.subject, displayDate(event.createdAt)].filter(Boolean).join(" · ")));
    return item;
  });
  $("recent-admin-audit").replaceChildren(...(auditItems.length ? auditItems : [
    element("li", enforceOnly ? "No recent blocked or held jobs." : "No administrative changes recorded."),
  ]));
}

function renderDailyUsage(departmentUsage) {
  const dailyUsage = departmentUsage.filter(({ pagesToday }) => Number(pagesToday) > 0)
    .sort((left, right) => Number(right.pagesToday) - Number(left.pagesToday)).slice(0, portalConfig.overviewLimit);
  const maximum = Number(dailyUsage[0]?.pagesToday ?? 1);
  const columns = element("div", "", "dashboard-columns");
  for (const { department, pagesToday } of dailyUsage) {
    const column = element("div", "", "dashboard-column");
    const value = element("div", "", "dashboard-column-value");
    value.append(element("strong", number.format(BigInt(pagesToday))));
    value.style.setProperty("--bar-height", Number(pagesToday) / maximum * 100 + "%");
    const track = element("div", "", "dashboard-column-track");
    track.append(value);
    column.append(track, element("span", department ?? "Unassigned"));
    columns.append(column);
  }
  $("dashboard-department-activity").replaceChildren(dailyUsage.length
    ? columns : element("p", "No printed pages recorded today.", "empty"));
}
