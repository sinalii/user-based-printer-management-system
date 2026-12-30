function dailyEmployeeGroups(jobs, today) {
  const groups = new Map();
  for (const job of jobs) {
    if (dayFormat.format(new Date(job.createdAt)) !== today) continue;
    if (!groups.has(job.employeeKey)) groups.set(job.employeeKey, { entries: [] });
    groups.get(job.employeeKey).entries.push(job);
  }
  return Array.from(groups.values());
}

function createPrintActivity() {
  let employeeHistoryExpanded = false;
  let employeeHistoryOffset = 0;
  let employeeHistorySequence = 0;
  let employeeHistoryTimer;
  let personalUsageSequence = 0;

  function renderJobs(event) {
    if (dashboard.role !== "manager" && hasGrant(dashboard, "printjobs.view_all")) {
      adminJobs.reset(event?.type === "submit" ? 0 : portalConfig.searchDelayMs);
      return;
    }
    const term = $("job-search").value.trim().toLowerCase();
    const decision = $("job-decision").value;
    const matches = job =>
      (!decision || job.decision === decision) &&
      [job.jobId, job.employeeName, job.owner, job.sourceComputerName, job.printer, job.documentName].some((value) => String(value ?? "").toLowerCase().includes(term));
    if (dashboard.role === "manager") {
      const groups = dailyEmployeeGroups(dashboard.jobs.filter(matches), dayFormat.format(new Date()));
      const total = groups.reduce((sum, group) => sum + group.entries.reduce((pages, job) => pages + Number(job.printedPages ?? 0), 0), 0);
      text("manager-jobs-count", "Today (SLT) | " + number.format(total) + (total === 1 ? " page printed" : " pages printed"));
      renderDailyEmployees("jobs", groups, term || decision ? "No jobs match these filters today." : "No print jobs recorded today.");
      return;
    }
    const jobs = dashboard.jobs.filter(matches);
    table("jobs", ["Job ID", "Employee", "Username", "Submitting PC", "Printer", "Document", "Printed pages", "Decision", "Reason", "Time (SLT)"],
      jobs.map((job) => [
        job.jobId, job.employeeName, job.owner, job.sourceComputerName, job.printer, documentLabel(job), printedPageCell(job),
        jobDecisionBadge(job),
        job.reason?.replaceAll("_", " "), displayDate(job.createdAt),
      ]), term || decision ? "No recent jobs match these filters." : "No print jobs have been recorded.");
  }

  function renderEmployeeActivityJobs(shown, emptyMessage) {
    text("manager-jobs-count", number.format(shown.reduce((sum, job) => sum + Number(job.printedPages ?? 0), 0)) + " pages printed in these jobs");
    table("jobs", ["Employee", "Username / User ID", "Department", "Job ID", "Printer", "Printed pages", "Decision", "Print Date & Time (SLT)", "Details"],
      shown.map((job) => {
        const user = element("div", job.owner);
        if (job.userId != null) user.append(element("small", "ID " + job.userId, "dashboard-printer-name"));
        const printer = element("div", job.queueId);
        if (job.printer !== job.queueId) printer.append(element("small", job.printer, "dashboard-printer-name"));
        return [job.employeeName ?? job.owner, user, job.departmentName, job.jobId, printer, printedPageCell(job), jobDecisionBadge(job),
          displayDate(job.createdAt), jobDetailsButton(job)];
      }), emptyMessage);
  }

  function renderEmployeeHistory(delay = 0, background = false) {
    clearTimeout(employeeHistoryTimer);
    const current = ++employeeHistorySequence;
    const personalPage = hasPersonalPage(dashboard) && !$("my-usage").hidden;
    const canView = (dashboard?.role === "employee" && hasGrant(dashboard, "printjobs.view_own")) ||
      (personalPage && hasGrant(dashboard, ...jobGrants));
    const activity = $("employee-activity");
    const slot = $(personalPage ? "personal-activity-slot" : "employee-activity-slot");
    if (activity.parentNode !== slot) slot.append(activity);
    activity.hidden = !canView;
    if (!canView) return;
    const expanded = employeeHistoryExpanded;
    const toggle = $("employee-history-toggle");
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.textContent = expanded ? "Show recent activity" : "View my print history";
    text("employee-activity-title", expanded ? "My Print History" : "My Recent Print Activity");
    $("employee-history-controls").hidden = !expanded;
    if (!background) $("employee-history-pager").hidden = true;
    const query = new URLSearchParams(expanded ? {
      search: $("employee-history-search").value,
      decision: $("employee-history-decision").value,
      offset: employeeHistoryOffset,
    } : {});
    employeeHistoryTimer = setTimeout(async () => {
      try {
        const result = await request("/api/dashboard/jobs/mine?" + query);
        if (current !== employeeHistorySequence) return;
        const rows = expanded ? result.jobs : result.jobs.slice(0, 6);
        table("employee-jobs", ["Job ID", "Document", "Printer", "Requested pages", "Printed pages", "Decision", "Date (SLT)"],
          rows.map((job) => {
            const printer = element("div", job.printer);
            if (job.queueId !== job.printer) printer.append(element("small", job.queueId, "dashboard-printer-name"));
            return [job.jobId, documentLabel(job), printer, job.pages, printedPageCell(job), jobDecisionBadge(job),
              displayDate(job.createdAt)];
          }), expanded ? "No personal print jobs match these filters." : "No personal print jobs have been recorded.");
        $("employee-history-pager").hidden = !expanded || (!employeeHistoryOffset && !result.hasNext);
        $("employee-history-previous").disabled = employeeHistoryOffset === 0;
        $("employee-history-next").disabled = !result.hasNext;
        text("employee-history-page", "Page " + (employeeHistoryOffset / portalConfig.historyPageSize + 1));
      } catch (error) {
        if (current !== employeeHistorySequence || background) return;
        $("employee-jobs").replaceChildren(element("p", error.message, "empty"));
      }
    }, delay);
  }

  async function renderPersonalUsage(background = false) {
    const current = ++personalUsageSequence;
    const quotaList = $("personal-quota-plans");
    if (!background) {
      text("personal-department-name", "My Print Usage");
      metrics("personal-usage-metrics", []);
      quotaList.replaceChildren(element("p", "Loading department quota…", "secondary"));
    }
    try {
      const data = await request("/api/dashboard/personal");
      if (current !== personalUsageSequence) return;
      text("personal-department-name", data.department ?? "My Print Usage");
      metrics("personal-usage-metrics", [
        ["Department", data.department ?? "Unassigned"],
        ...(data.totals ? [
          ["My Printed Pages", number.format(BigInt(data.totals.printedPages)), confirmationDetail(data.totals), "chart", null, data.quotas.some(overMonthlyQuota)],
        ] : []),
      ]);
      const plans = data.quotas.map((quota) => {
        const title = titleCase(quotaPeriodType(quota.period)) + " · " + quotaPeriodLabel(quota.period);
        const plan = element("section", "", "personal-quota-plan");
        const bars = element("div", "", "personal-quota-bars");
        const department = element("div", "");
        department.append(element("h4", "Department usage"), quotaUsageBar(quota, title + " department usage"));
        bars.append(department);
        if (quota.personalPages != null) {
          const contribution = element("div", "");
          const personal = quotaUsageBar({ allocated: quota.allocated, used: Number(quota.personalPages) }, title + " personal usage", false);
          if (overMonthlyQuota(quota)) personal.classList.add("quota-usage-exceeded");
          contribution.append(element("h4", "Your printed pages within this plan"), personal);
          bars.append(contribution);
        }
        plan.append(element("h3", title), bars);
        return plan;
      });
      quotaList.replaceChildren(...(plans.length ? plans : [
        element("p", !data.department ? "Your account has no assigned department." :
          data.canViewQuota ? "Your department has no active quota plans." : "Quota details are unavailable for your account.", "empty"),
      ]));
    } catch (error) {
      if (!background && current === personalUsageSequence) quotaList.replaceChildren(element("p", error.message, "empty"));
    }
  }

  function showPersonalPage(wasPersonalPage) {
    if (!wasPersonalPage) {
      employeeHistoryExpanded = true;
      employeeHistoryOffset = 0;
    }
    renderPersonalUsage();
    renderEmployeeHistory();
  }

  function cancel() {
    personalUsageSequence++;
    employeeHistorySequence++;
    clearTimeout(employeeHistoryTimer);
    $("employee-activity").hidden = true;
  }

  function reset() {
    cancel();
    $("employee-jobs").replaceChildren();
    employeeHistoryExpanded = false;
    employeeHistoryOffset = 0;
    $("employee-history-search").value = "";
    $("employee-history-decision").value = "";
  }

  $("job-search-form").addEventListener("submit", event => {
    event.preventDefault();
    renderJobs(event);
  });
  $("job-search").addEventListener("input", renderJobs);
  $("job-decision").addEventListener("change", renderJobs);
  $("employee-history-toggle").addEventListener("click", () => {
    employeeHistoryExpanded = !employeeHistoryExpanded;
    employeeHistoryOffset = 0;
    renderEmployeeHistory();
  });
  $("employee-history-search").addEventListener("input", () => {
    employeeHistoryOffset = 0;
    renderEmployeeHistory(portalConfig.searchDelayMs);
  });
  $("employee-history-decision").addEventListener("change", () => {
    employeeHistoryOffset = 0;
    renderEmployeeHistory();
  });
  $("employee-history-previous").addEventListener("click", () => {
    employeeHistoryOffset = Math.max(0, employeeHistoryOffset - portalConfig.historyPageSize);
    renderEmployeeHistory();
  });
  $("employee-history-next").addEventListener("click", () => {
    employeeHistoryOffset += portalConfig.historyPageSize;
    renderEmployeeHistory();
  });

  function refreshHistory() {
    if (!$("my-usage").hidden) renderPersonalUsage(true);
    renderEmployeeHistory(0, true);
  }
  return { render: renderJobs, renderRows: renderEmployeeActivityJobs, renderHistory: renderEmployeeHistory, refreshHistory, showPersonalPage, cancel, reset };
}
