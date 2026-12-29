function documentLabel(job) {
  const title = job.documentName?.trim();
  return title && title.toLowerCase() !== "print document" ? title : "Document name unavailable";
}

function confirmationDetail(summary) {
  if (dashboard?.role === "manager") {
    const blocked = Number(summary.blockedJobs ?? 0);
    return number.format(blocked) + (blocked === 1 ? " job blocked" : " jobs blocked");
  }
  const pending = Number(summary.unconfirmedJobs ?? 0);
  return pending ? number.format(pending) + (pending === 1 ? " job unconfirmed" : " jobs unconfirmed") : "Confirmed by Windows";
}

function printedPageLabel(job) {
  if (job.decision === "block") return 0;
  if (dashboard?.role === "employee") return job.printedPages ?? 0;
  return job.printedPages ?? (dashboard?.role === "manager" ? "—" : "Unconfirmed");
}

function jobDecisionBadge(job) {
  const label = job.decision === "block" && job.reason === "quota_exceeded"
    ? "Blocked (quota exceeded)" : decisionLabel[job.decision] ?? titleCase(job.decision);
  return badge(job.decision, label);
}

function renderDailyEmployees(container, groups, emptyMessage) {
  const rows = groups.map(({ entries }) => {
    const latest = entries[0];
    const toggle = element("button", latest.employeeName || latest.owner, "employee-log-link");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    const printed = entries.reduce((sum, job) => sum + Number(job.printedPages ?? 0), 0);
    const row = [toggle, latest.owner, number.format(entries.length), number.format(printed)];
    row.push(number.format(entries.filter(job => job.decision === "block").length), displayDate(latest.createdAt));
    return row;
  });
  table(container, ["Employee", "Username", "Jobs", "Pages printed",
    "Blocked jobs", "Latest job (SLT)"],
    rows, emptyMessage);
  rows.forEach(([toggle], index) => {
    const row = toggle.closest("tr");
    row.className = "daily-employee";
    let detail;
    row.addEventListener("click", () => {
      if (detail) {
        detail.remove();
        detail = null;
        toggle.setAttribute("aria-expanded", "false");
        return;
      }
      detail = document.createElement("tr");
      row.after(detail);
      const cell = detail.insertCell();
      cell.colSpan = row.cells.length;
      cell.id = container + "-daily-" + index;
      toggle.setAttribute("aria-expanded", "true");
      table(cell.id, ["Time (SLT)", "Printer", "Document", "Requested pages", "Printed pages", "Decision", "Details"],
        groups[index].entries.map(job => [displayDate(job.createdAt), job.printer, documentLabel(job), job.pages, printedPageLabel(job),
          jobDecisionBadge(job), jobDetailsButton(job, { iconOnly: true })]));
    });
  });
}

function jobDetailsButton(job, { iconOnly = false } = {}) {
  const button = element("button", iconOnly ? "" : "View");
  button.type = "button";
  if (iconOnly) {
    button.className = "job-details-icon";
    button.title = "View job details";
    button.setAttribute("aria-label", "View details for job " + job.jobId);
    button.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>`;
  }
  button.addEventListener("click", () => {
    table("job-detail-data", ["Field", "Value"], [
      ["Job ID", job.jobId], ["User ID", job.userId], ["Username", job.owner], ["Employee", job.employeeName],
      ["Department", job.departmentName], ["Printer", job.printer], ["Printer ID", job.queueId],
      ["Submitting PC", job.sourceComputerName], ["Document", documentLabel(job)], ["Requested pages", job.pages], ["Printed pages", printedPageLabel(job)],
      ["Decision", decisionLabel[job.decision] ?? job.decision], ["Reason", dashboard?.role === "manager" && job.decision === "observed" && job.printedPages == null
        ? "Observed in Windows queue" : job.reason?.replaceAll("_", " ")],
      ["Recorded (SLT)", displayDate(job.createdAt)],
    ]);
    $("job-details").showModal();
  });
  return button;
}

function createAdminJobs() {
  let offset = 0;
  let sequence = 0;
  let timer;
  const { adminPageSize: pageSize, filterDelayMs } = portalConfig;
  const emptyMessage = "No print jobs match these filters.";
  const period = $("job-period");
  const decision = $("job-decision");
  const search = $("job-search");
  const department = $("job-department");
  const printer = $("job-printer");
  const previous = $("job-previous");
  const next = $("job-next");

  function canViewJobs() {
    return dashboard?.role !== "manager" && hasGrant(dashboard, "printjobs.view_all") && !$("activity").hidden;
  }

  function render(delay = 0) {
    clearTimeout(timer);
    const current = ++sequence;
    if (!canViewJobs()) return;
    const query = new URLSearchParams({
      search: search.value, decision: decision.value, period: period.value,
      departmentId: department.value, queueId: printer.value,
      offset: String(offset),
    });
    timer = setTimeout(async () => {
      try {
        const result = await request(adminPath("/jobs?") + query);
        if (current !== sequence || !canViewJobs()) return;
        table("jobs", ["User", "Department", "Printer", "Document", "Printed pages", "Decision", "Time (SLT)", "Details"],
          result.jobs.map((job) => [job.employeeName ?? job.owner, job.departmentName, job.printer, documentLabel(job),
            printedPageLabel(job), jobDecisionBadge(job),
            displayDate(job.createdAt), jobDetailsButton(job, { iconOnly: true })]), emptyMessage);
        previous.disabled = offset === 0;
        next.disabled = !result.hasNext;
        text("job-page", "Page " + (offset / pageSize + 1));
      } catch (error) {
        if (current !== sequence || !canViewJobs()) return;
        await run(async () => { throw error; }, "status");
      }
    }, delay);
  }

  function renderJobDepartmentFilter() {
    const select = department;
    const previous = select.value;
    select.replaceChildren(new Option("All departments", ""), ...adminData.departments.map(({ id, name }) => new Option(name, id)));
    select.value = adminData.departments.some(({ id }) => String(id) === previous) ? previous : "";
    renderJobPrinterFilter();
  }

  function renderJobPrinterFilter() {
    const departmentId = department.value;
    const select = printer;
    const previous = select.value;
    const printers = departmentId ? adminData.printers.filter((printer) => String(printer.departmentId) === departmentId) : [];
    const defaultLabel = departmentId ? (printers.length ? "All printers" : "No assigned printers") : "Choose a department first";
    select.replaceChildren(new Option(defaultLabel, ""), ...printers.map(({ id, name }) => new Option(name + " (" + id + ")", id)));
    select.value = printers.some(({ id }) => id === previous) ? previous : "";
    select.disabled = !printers.length;
  }

  function reset(delay = filterDelayMs) {
    offset = 0;
    render(delay);
  }

  period.addEventListener("change", () => reset());
  department.addEventListener("change", () => {
    printer.value = "";
    renderJobPrinterFilter();
    reset();
  });
  printer.addEventListener("change", () => reset());
  previous.addEventListener("click", () => { offset = Math.max(0, offset - pageSize); render(); });
  next.addEventListener("click", () => { offset += pageSize; render(); });

  const selection = $("history-department");
  const back = $("department-previous");
  const forward = $("department-next");
  let departmentOffset = 0;
  let departmentSequence = 0;

  async function renderDepartment() {
    const current = ++departmentSequence;
    const panel = $("department-history");
    panel.hidden = !hasGrant(dashboard, "printjobs.view_all") || !selection.value;
    if (panel.hidden || $("departments").hidden) return;
    back.disabled = forward.disabled = true;
    $("department-pager").hidden = true;
    text("department-history-date", "");
    text("department-page", "");
    text("department-jobs", "Loading print history…");
    const query = new URLSearchParams({ group: "employee", departmentId: selection.value, offset: departmentOffset });
    try {
      const result = await request(adminPath("/jobs?") + query);
      if (current !== departmentSequence || !hasGrant(dashboard, "printjobs.view_all")) return;
      if (result.jobs.length) {
        const latest = new Date(result.jobs[0].entries[0].createdAt);
        const date = latest.toLocaleDateString("en-GB", { timeZone: portalConfig.timeZone, dateStyle: "medium" });
        const label = dayFormat.format(latest) === dayFormat.format(new Date()) ? "Today" : "Latest activity";
        text("department-history-date", label + " - " + date + " (SLT)");
      }
      renderDailyEmployees("department-jobs", result.jobs, "No print jobs recorded for this department in the past month.");
      $("department-pager").hidden = !departmentOffset && !result.hasNext;
      text("department-page", "Page " + (departmentOffset / pageSize + 1));
      back.disabled = departmentOffset === 0;
      forward.disabled = !result.hasNext;
    } catch (error) {
      if (current === departmentSequence) text("department-jobs", error.message);
    }
  }

  selection.addEventListener("change", () => { departmentOffset = 0; renderDepartment(); });
  back.addEventListener("click", () => { departmentOffset -= pageSize; renderDepartment(); });
  forward.addEventListener("click", () => { departmentOffset += pageSize; renderDepartment(); });

  function refreshFilters() {
    renderJobDepartmentFilter();
    const selected = selection.value;
    selection.replaceChildren(...adminData.departments.map(({ id, name }) => new Option(name, id)));
    if (adminData.departments.some(({ id }) => String(id) === selected)) selection.value = selected;
    else departmentOffset = 0;
    renderDepartment();
  }

  return { render, reset, refreshFilters, renderDepartment };
}
