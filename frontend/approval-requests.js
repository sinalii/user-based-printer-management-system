function reviewButtons(item) {
  const actions = document.createElement("div");
  actions.className = "dialog-actions";
  if (item.status !== "pending") return actions;
  for (const [status, label] of [["approved", "Approve"], ["rejected", "Reject"]]) {
    const button = element("button", label, status === "approved" ? "primary" : "");
    button.type = "button";
    button.addEventListener("click", () => run(async () => {
      await request("/api/dashboard/requests/" + item.id, { method: "PATCH", body: { status } });
      await load();
      text("status", "Request " + status + ".");
    }, "status", [...actions.querySelectorAll("button")]));
    actions.append(button);
  }
  return actions;
}

function approvalButtons(account) {
  const button = element("button", "Approve", "primary");
  button.type = "button";
  button.setAttribute("aria-label", "Approve " + account.username);
  button.addEventListener("click", () => run(async () => {
      const needsReference = account.signup && account.role === "manager";
      const requestReference = needsReference
        ? prompt("Verify the applicant through a trusted company channel, then enter the request reference they provided.")
        : null;
      if (needsReference ? !requestReference?.trim()
        : !confirm("Confirm you verified this request with " + account.email + " through a trusted company channel.")) return;
      await request("/api/dashboard/account-requests/" + account.id, {
        method: "PUT", body: { identityConfirmed: true, requestReference },
      });
      await load();
      text("status", "Access request approved.");
  }, "status", [button]));
  const reject = element("button", "Reject");
  reject.type = "button";
  reject.addEventListener("click", () => run(async () => {
    await request("/api/dashboard/account-requests/" + account.id, { method: "DELETE" });
    await load();
    text("status", "Access request rejected.");
  }, "status", [button, reject]));
  const controls = element("div", "", "actions");
  controls.append(button, reject);
  return controls;
}

function renderRequestPeriods() {
  const form = $("request-form");
  const quotas = dashboard.requestableQuotas ?? [];
  const department = dashboard.departments.find(({ id }) => id === dashboard.managedDepartmentId);
  form.elements.department.value = department?.name ?? quotas[0]?.department ?? "Assigned department";
  const periodSelect = form.elements.period;
  const previous = periodSelect.value;
  periodSelect.replaceChildren(...quotas.map(({ period, allocated }) => new Option(
    titleCase(quotaPeriodType(period)) + " · " + number.format(allocated) + " pages · " + quotaPeriodLabel(period), period)));
  if (quotas.some(({ period }) => period === previous)) periodSelect.value = previous;
  if (!quotas.length) periodSelect.append(new Option("No active plans", ""));
  periodSelect.disabled = !quotas.length;
  form.querySelector('button[type="submit"]').disabled = quotas.length === 0;
  $("quota-request-no-plans").hidden = quotas.length > 0;
}

function renderQuotaRequests() {
  if (!dashboard) return;
  const { requests, permissions } = dashboard;
  const canApproveQuotas = permissions.includes("quotas.approve");
  const filter = canApproveQuotas ? $("request-filter").value : "";
  const requestHeadings = ["Request", "Department", "Requested by", "Period", "Extra pages", "Reason", "Submitted (SLT)", "Status"];
  const visible = requests.filter(item => !filter || item.status === filter);
  const showReview = canApproveQuotas && visible.some(item => item.status === "pending");
  if (showReview) requestHeadings.push("Review");
  table("requests-table", requestHeadings, visible.map((item) => {
    const row = [item.id, item.department, item.username, quotaPeriodLabel(item.period), number.format(item.pages),
      item.reason, displayDate(item.createdAt), badge(item.status)];
    if (showReview) row.push(reviewButtons(item));
    return row;
  }), filter ? "No " + filter + " quota requests." : "No quota increase requests have been submitted.");
}

function renderRequests(canReviewAccounts) {
  $("manager-request-panel").hidden = !dashboard.canApplyForManager;
  $("employee-manager-pending").hidden = !dashboard.managerRequestPending;
  const managerRequest = $("employee-manager-request");
  managerRequest.hidden = dashboard.managerRequestPending;
  managerRequest.elements.departmentId.replaceChildren(new Option("Select department", ""),
    ...managerRequestDepartments.map(({ id, name }) => new Option(name, id)));
  renderQuotaRequests();
  if (canReviewAccounts) renderAccountRequests();
}

let reviewVersion = 0;
async function refreshAccountRequests() {
  const session = dashboard;
  const version = ++reviewVersion;
  try {
    const requests = await request("/api/dashboard/account-requests");
    if (session !== dashboard || version !== reviewVersion) return;
    managerSignups = requests;
    renderAccountRequests();
  } catch {
    if (session === dashboard && version === reviewVersion) {
      text("account-requests", "Could not refresh account requests. Reopen Approvals to retry.");
    }
  }
}

function renderAccountRequests() {
  table("account-requests", ["Username", "Work email", "Requested role", "Department", "Requested (SLT)", "Review"],
      managerSignups.map((account) => [account.username, account.email, account.role === "manager" ? "Department Manager" : "Employee", account.department,
        displayDate(account.accessRequestedAt), approvalButtons(account)]),
    "No employee or manager requests are awaiting approval.");
}

function bindRequestForms() {
  submit("employee-manager-request", "status", async ({ departmentId }) => {
    await request("/api/dashboard/manager-request", { method: "POST", body: { departmentId: Number(departmentId) } });
    await load();
    text("status", "Manager request submitted.");
  });
  submit("request-form", "request-status", async ({ period, pages, reason }, form) => {
    if (!period) return;
    await request("/api/dashboard/requests", { method: "POST", body: { period, pages: Number(pages), reason: reason.trim() } });
    $("request-dialog").close();
    form.reset();
    location.hash = "requests";
    await run(async () => {
      await load();
      text("status", "Request sent to the administrator.");
    }, "status");
  });

  $("open-request").addEventListener("click", () => {
    text("request-status", "");
    renderRequestPeriods();
    $("request-dialog").showModal();
  });
  $("dismiss-quota-request").addEventListener("click", () => $("request-dialog").close());
  $("close-request").addEventListener("click", () => $("request-dialog").close());
  $("request-filter").addEventListener("change", renderQuotaRequests);
}
