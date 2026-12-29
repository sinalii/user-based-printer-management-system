function renderAdminOverview(printers, pending) {
  const { today, activity, departmentUsage } = adminData.analytics;
  const showPrinters = hasGrant(dashboard, "printers.view", "printers.manage");
  const showVolume = hasGrant(dashboard, "printjobs.view_all");
  const showQuota = hasGrant(dashboard, "quotas.view", "quotas.manage");
  const showPending = hasGrant(dashboard, "quotas.approve");
  const counts = Object.fromEntries(Object.keys(printerStatuses).map(key => [key, 0]));
  for (const printer of printers) counts[printerStatus(printer)]++;
  const { available: healthy, unmonitored } = counts;
  const attention = printers.length - healthy - unmonitored;
  const health = { counts, healthy, unmonitored, attention, total: printers.length };
  renderOverviewHeader({ showPrinters, showQuota, showVolume, showPending }, health, today, pending);
  // The combined site view needs both inventory and organization-wide usage.
  if (dashboard.role === "admin" && showPrinters && showVolume) {
    $("organisation-analytics").hidden = true;
    $("metrics").replaceChildren();
    overviewDashboard.render(printers, health, pending, { showPrinters, showVolume, showQuota, showPending });
    return;
  }
  renderQueueHealth(health);
  renderQuotaUtilization(activity);
  renderPrintVolume(activity);
  renderTodayMetrics(today, showVolume);
  renderOperationalInsights(today, pending, health);
  renderRecentAudit();
  renderDailyUsage(departmentUsage);
}

function renderOverviewHeader(access, health, today, pending) {
  const { showPrinters, showQuota, showVolume, showPending } = access;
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
  metrics("metrics", [
    ...(showPrinters ? [
      ["Total Printers", number.format(total), "Registered queues"],
      ["Available / Unmonitored / Attention", [healthy, unmonitored, attention].map((count) => number.format(count)).join(" / "), "Reported queue status"],
    ] : []),
    ...(showVolume ? [["Pages Printed Today", number.format(BigInt(today.printed ?? 0)), confirmationDetail(today)]] : []),
    ...(showPending ? [["Pending Approvals", number.format(pending), "Quota and account requests"]] : []),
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
    if (overMonthlyQuota(quota)) total.overDepartments = (total.overDepartments ?? 0) + 1;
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

function renderQuotaUtilization(activity) {
  const today = activity.at(-1)?.day ?? dayFormat.format(new Date());
  const quotaDisplay = $("quota-utilization-detail");
  text("quota-window", "Active plans");
  const groups = activeQuotaGroups(dashboard.quotas, today);
  quotaDisplay.replaceChildren();
  for (const { type, totals } of groups) {
    quotaDisplay.append(element("strong", titleCase(type)), quotaUsageBar(totals, type + " quota"));
  }
  if (!groups.length) quotaDisplay.append(element("p", "No active quota plans.", "empty"));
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
    [attention, "Queues needing attention", "Agents without a recent healthy check-in", hasGrant(dashboard, ...managementPages["master-printers"]) ? "#master-printers" : null],
  ].filter(([count]) => count > 0);
  $("operational-insights").replaceChildren(...(insights.length ? insights.map(([count, label, action, href]) => {
    const detail = element(href ? "a" : "span", action);
    if (href) detail.href = href;
    const item = element("li", "");
    item.append(element("strong", label + " · " + number.format(count)), detail);
    return item;
  }) : [element("li", total ? "No current operational alerts." : "Register a printer to begin monitoring.")]));
}

function renderRecentAudit() {
  const canSeeAudit = hasGrant(dashboard, "audit.view");
  text("organisation-audit-title", "Recent Enforcement & Audit");
  $("organisation-audit-link").hidden = !canSeeAudit;
  const recentEvents = adminData.audit.slice(0, portalConfig.overviewLimit);
  const auditItems = recentEvents.map((event) => {
    const item = element("li", "");
    item.append(element("strong", event.action), element("span", [event.subject, displayDate(event.createdAt)].filter(Boolean).join(" · ")));
    return item;
  });
  $("recent-admin-audit").replaceChildren(...(auditItems.length ? auditItems : [
    element("li", "No administrative changes recorded."),
  ]));
}

function renderDailyUsage(departmentUsage) {
  const dailyUsage = departmentUsage.filter(({ pagesToday }) => Number(pagesToday) > 0)
    .sort((left, right) => Number(right.pagesToday) - Number(left.pagesToday)).slice(0, portalConfig.overviewLimit);
  const maximum = Number(dailyUsage[0]?.pagesToday ?? 1);
  const today = dayFormat.format(new Date());
  const over = new Set((dashboard.quotas ?? []).filter(q => quotaPlanActive(q, today) && overMonthlyQuota(q)).map(q => q.department));
  const columns = element("div", "", "dashboard-columns");
  for (const { department, pagesToday } of dailyUsage) {
    const column = element("div", "", "dashboard-column");
    const value = element("div", "", "dashboard-column-value");
    if (over.has(department)) value.classList.add("above-monthly");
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
