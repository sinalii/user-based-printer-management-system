function workspaceContext(user) {
  const { role } = user;
  return {
    admin: role === "admin",
    manager: role === "manager",
    employee: role === "employee",
    canRequest: hasGrant(user, "quotas.request") && user.managedDepartmentId != null,
    canReviewAccounts: hasGrant(user, "managers.review"),
    canApprove: hasGrant(user, "quotas.approve"),
    canSeeAllJobs: hasGrant(user, "printjobs.view_all"),
  };
}

function workspacePages({ admin, employee, canRequest }) {
  const approvals = canRequest || hasGrant(dashboard, "quotas.approve", "managers.review");
  const showSharedActivity = employee ? hasGrant(dashboard, "printjobs.view_all", "printjobs.view_department") :
    hasGrant(dashboard, ...jobGrants);
  const overview = { manager: "Department overview", employee: "Dashboard" };
  const pages = {
    overview: admin ? adminPages.overview : [overview[dashboard.role], "Review printing and quota usage."],
    ...(hasPersonalPage(dashboard) ? { "my-usage": ["My Print Usage", "Review your own print history and shared department quota."] } : {}),
    ...(showSharedActivity ? { activity:
      admin ? adminPages.activity : ["Print activity", "Review the latest recorded print decisions."] } : {}),
    ...(approvals ? { requests: adminPages.requests } : {}),
    ...Object.fromEntries(Object.entries(managementPages)
      .filter(([, codes]) => hasGrant(dashboard, ...codes)).map(([page]) => [page, adminPages[page]])),
  };
  if (admin) {
    if (hasGrant(dashboard, "audit.view")) pages.audit = adminPages.audit;
    if (canOpenAdminReports(dashboard))
      pages.reports = ["Reports", "Download printing, quota and audit data as CSV, Excel or PDF files."];
    else delete pages.reports;
  }
  return { pages, showSharedActivity };
}

function renderManagerNavigation(context) {
  const { pages } = workspacePages(context);
  const nav = $("manager-nav");
  nav.replaceChildren();
  function addLink(id, icon, label) {
    const link = element("a", label);
    link.href = "#" + id;
    link.dataset.icon = icon;
    if (id === "overview") link.addEventListener("click", () => window.scrollTo(0, 0));
    nav.append(link);
  }
  addLink("overview", "home", pages.overview[0]);
  for (const [id, icon] of [
    ["printers-panel", "printer"], ["department-week", "chart"], ["quota-summary", "chart"], ["contribution-panel", "people"],
    ["activity", "file"], ["requests", "send"], ["overview-agents-panel", "settings"],
    ["quota-history", "chart"], ["manager-request-panel", "check"],
  ]) {
    const section = $(id);
    if (section.hasAttribute("data-panel") ? !Object.hasOwn(pages, id) : section.hidden) continue;
    addLink(id, icon, section.querySelector("h2").textContent);
  }
  for (const id of Object.keys(managementPages)) {
    if (!Object.hasOwn(pages, id) || id === "quota-create") continue;
    if (id === "departments" && !hasGrant(dashboard, "departments.manage")) continue;
    const icon = $("workspace-nav").querySelector('[data-page="' + id + '"]')?.dataset.icon;
    addLink(id, icon || "file", pages[id][0]);
  }
  if (pages["my-usage"]) addLink("my-usage", "file", pages["my-usage"][0]);
}

function showPanels({ personalPage, pages, page, singlePage }) {
  document.querySelectorAll("[data-panel]").forEach((node) => {
    if (personalPage || node.id === "my-usage") {
      node.hidden = !personalPage || node.id !== "my-usage";
      return;
    }
    const includeSection = Object.hasOwn(pages, node.id) &&
      (node.id !== "departments" || hasGrant(dashboard, "departments.manage"));
    node.hidden = singlePage ? !includeSection : node.id !== page;
  });
}

function route() {
  let hash = location.hash.slice(1);
  if (!dashboard) return access.render(hash);
  const context = workspaceContext(dashboard);
  const { admin, employee, manager, canRequest } = context;
  if (admin) {
    const alias = Object.hasOwn(adminAliases, hash) ? adminAliases[hash] : null;
    if (alias) {
      hash = alias;
      history.replaceState(null, "", "#" + hash);
    }
  }
  const { pages } = workspacePages(context);
  const singlePage = manager || employee;
  const personalPage = hash === "my-usage" && hasPersonalPage(dashboard);
  const wasPersonalPage = !$("my-usage").hidden;
  const page = personalPage ? "my-usage" :
    singlePage ? "overview" : Object.hasOwn(pages, hash) ? hash : "overview";
  text("heading", pages[page][0]);
  text("page-description", pages[page][1]);
  if (page === "requests" && context.canApprove && $("requests").hidden) {
    $("request-filter").value = "pending";
    renderQuotaRequests();
  }
  showPanels({ personalPage, pages, page, singlePage });
  if (page === "requests" && context.canReviewAccounts) refreshAccountRequests();
  quotaEditor.monitor(page === "quota");
  monitorActiveQueue(admin && page === "master-printers" && hasGrant(dashboard, "agents.view"));
  const reviewJobs = admin && page === "overview" && context.canSeeAllJobs;
  employeeActivity(reviewJobs && $("overview-dashboard").hidden);
  overviewDashboard.monitor(reviewJobs && !$("overview-dashboard").hidden);
  if (page === "departments") adminJobs.renderDepartment();
  if (hasGrant(dashboard, "printjobs.view_all") && !$("activity").hidden) adminJobs.render();
  if (manager) {
    const nav = $("manager-nav");
    const current = Array.from(nav.children).find(link => link.hash === location.hash) || nav.firstElementChild;
    nav.querySelector("[aria-current]")?.removeAttribute("aria-current");
    current.setAttribute("aria-current", "page");
    if (hash === "overview" || personalPage) window.scrollTo(0, 0);
    else if (current.hash === location.hash && hash) $(hash).scrollIntoView({ block: "start" });
    else if (wasPersonalPage) window.scrollTo(0, 0);
  } else if (personalPage !== wasPersonalPage) window.scrollTo(0, 0);
  else if (singlePage && page === "overview" && hash !== "overview" && Object.hasOwn(pages, hash) && !$(hash).hidden)
    $(hash).scrollIntoView({ block: "start" });
  document.querySelectorAll("[data-page]").forEach((link) => {
    if (link.dataset.page === (page === "quota-create" ? "quota" : page)) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  $("open-request").hidden = admin || !canRequest || !["overview", "requests"].includes(page);
  $("overview-usage-export").hidden = !singlePage || page !== "overview" || !canExportUsage(dashboard);
  $("personal-usage-back").hidden = !personalPage;
  if (personalPage) printActivity.showPersonalPage(wasPersonalPage);
  else if (wasPersonalPage) printActivity.cancel();
}
