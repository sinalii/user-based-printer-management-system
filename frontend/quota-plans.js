function quotaPeriodType(period) {
  return period.endsWith("-W") ? "weekly" : period.length === 10 ? "daily" : "monthly";
}

function currentQuotaPeriod(kind, today) {
  if (kind === "monthly") return today.slice(0, 7);
  if (kind === "daily") return today;
  const monday = new Date(today + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10) + "-W";
}

function quotaPeriodDates(period) {
  const type = quotaPeriodType(period);
  const start = type === "monthly" ? period + "-01" : period.slice(0, 10);
  const end = new Date(start + "T00:00:00Z");
  if (type === "monthly") end.setUTCMonth(end.getUTCMonth() + 1, 0);
  if (type === "weekly") end.setUTCDate(end.getUTCDate() + 6);
  return [start, end.toISOString().slice(0, 10)];
}

function quotaPeriodLabel(period) {
  const type = quotaPeriodType(period);
  if (type === "weekly") return quotaPeriodDates(period).join(" – ");
  return type === "daily" ? period : displayMonth(period);
}

function quotaPlanActive({ startDate, endDate }, today) {
  return startDate <= today && today <= endDate;
}

function quotaStatus(quota, today) {
  if (quota.startDate > today) return ["Upcoming", "hold"];
  if (quota.endDate < today) return ["Past", "hold"];
  if (quota.used > quota.allocated) return ["Exceeded", "block"];
  return overMonthlyQuota(quota) ? ["Above normal quota", "block"] : ["Active", "allow"];
}

function createQuotaEditor() {
  let editingQuota = null;
  const form = $("quota-form");
  const filter = $("quota-filter");

  function resetQuotaEditor() {
    editingQuota = null;
    form.reset();
    form.elements.departmentId.disabled = false;
    form.elements.periodType.disabled = false;
    text("quota-form-title", "Create Budget Quota Plan");
    renderQuotaDates();
    renderQuotaPreview();
  }

  function renderQuotaDates() {
    const { elements: fields } = form;
    fields.startDate.value = editingQuota?.startDate ?? dayFormat.format(new Date());
    fields.autoRenew.checked = !editingQuota || editingQuota.recurringAllowance != null;
    updateDates();
    if (editingQuota) fields.endDate.value = editingQuota.endDate;
  }

  function updateDates() {
    const { elements: fields } = form;
    const repeat = fields.autoRenew.checked;
    const next = { daily: "day", weekly: "Monday", monthly: "month" }[fields.periodType.value];
    fields.endDate.readOnly = repeat;
    text("quota-end-help", repeat
      ? "The allowance renews next " + next + " with zero usage. One-time increases expire."
      : "Leave the end date blank to use the plan's standard end date.");
    if (!fields.startDate.value) return;
    const period = editingQuota?.period ?? currentQuotaPeriod(fields.periodType.value, fields.startDate.value);
    const [first, end] = quotaPeriodDates(period);
    fields.startDate.min = editingQuota ? first : "";
    fields.startDate.max = editingQuota ? end : "";
    fields.endDate.min = fields.startDate.value;
    fields.endDate.value = end;
  }

  function renderQuotaPreview() {
    const value = form.elements.allocated.value;
    text("quota-preview", value === "" ? "" : number.format(Number(value) - (editingQuota?.used ?? 0) - (editingQuota?.reserved ?? 0)) + " pages remaining");
  }

  function renderQuotaPlans() {
    if (!dashboard?.permissions.includes("quotas.manage")) return;
    const kind = filter.value;
    const today = dayFormat.format(new Date());
    const quotas = dashboard.quotas.filter((q) => !kind || kind === q.periodType);
    const active = quotas.filter((quota) => quotaPlanActive(quota, today));
    const exceedsMonthly = active.some(overMonthlyQuota);
    const summaryLabel = kind ? "Current " + kind + " plans" : "All current plans";
    metrics("quota-metrics", [
      ["Active Plans", number.format(active.length), summaryLabel],
      ["Exceeded", number.format(active.filter((q) => q.used > q.allocated || overMonthlyQuota(q)).length), "Plans above normal allowance", "chart", null, exceedsMonthly],
      ["Allocated", number.format(active.reduce((sum, q) => sum + q.allocated, 0)), "Pages across active plans"],
      ["Used", number.format(active.reduce((sum, q) => sum + q.used, 0)), "Pages recorded across active plans", "chart", null, exceedsMonthly],
    ]);
    const columns = ["Department", "Plan", "Period", "Start Date", "End Date", "Quota Usage", "Status", "Action"];
    table("quota-plans", columns,
      quotas.map((q) => {
        const type = q.periodType;
        const [status, tone] = quotaStatus(q, today);
        const button = element("button", "Adjust");
        button.type = "button";
        button.addEventListener("click", () => {
          location.hash = "quota-create";
          editingQuota = q;
          form.elements.departmentId.value = q.departmentId;
          form.elements.periodType.value = type;
          form.elements.allocated.value = q.allocated;
          form.elements.departmentId.disabled = true;
          form.elements.periodType.disabled = true;
          text("quota-form-title", "Adjust " + q.department + " Quota");
          renderQuotaDates();
          renderQuotaPreview();
        });
        return [q.department, titleCase(type) + (q.recurringAllowance != null ? " (repeats)" : ""), quotaPeriodLabel(q.period), q.startDate, q.endDate,
          quotaUsageBar(q, q.department + " " + type + " quota"),
          badge(tone, status), button];
      }), "No quota plans in this view.");
    for (const cell of $("quota-plans").querySelectorAll("tbody td")) {
      cell.dataset.label = columns[cell.cellIndex];
    }
  }

  filter.addEventListener("change", renderQuotaPlans);
  for (const field of ["periodType", "startDate", "autoRenew"]) {
    form.elements[field].addEventListener("change", updateDates);
  }
  form.addEventListener("input", renderQuotaPreview);
  $("quota-back").addEventListener("click", resetQuotaEditor);
  $("quota-create-link").addEventListener("click", resetQuotaEditor);
  submit("quota-form", "status", async ({ departmentId, periodType, allocated, startDate, endDate, autoRenew }) => {
    const period = editingQuota?.period ?? currentQuotaPeriod(periodType, startDate);
    const [, standardEnd] = quotaPeriodDates(period);
    const plan = await request("/api/dashboard/quota", {
      method: editingQuota ? "PUT" : "POST", body: {
        departmentId: editingQuota?.departmentId ?? Number(departmentId),
        ...(editingQuota ? { period } : { periodType }), allocated: Number(allocated),
        startDate, autoRenew: Boolean(autoRenew),
        endDate: endDate && endDate !== standardEnd ? endDate : null,
      },
    });
    filter.value = plan.periodType;
    await load();
    resetQuotaEditor();
    location.hash = "quota";
    text("status", "Quota saved.");
  });

  let timer, generation = 0;
  function monitor(active) {
    const version = ++generation;
    clearTimeout(timer);
    if (!active) return;
    const session = dashboard;
    async function refresh() {
      try {
        if (document.hidden) return;
        const plans = await request("/api/dashboard/quotas");
        if (version !== generation || session !== dashboard) return;
        text("quota-refresh-status", "");
        if (JSON.stringify(plans) !== JSON.stringify(session.quotas)) {
          session.quotas = plans;
          renderQuotaPlans();
        }
      } catch {
        if (version === generation) text("quota-refresh-status", "Quota refresh failed. Showing the last available figures.");
      } finally {
        if (version === generation && session === dashboard) timer = setTimeout(refresh, 15000);
      }
    }
    refresh();
  }

  return { render: renderQuotaPlans, reset: resetQuotaEditor, monitor };
}
