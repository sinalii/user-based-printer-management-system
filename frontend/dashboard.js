let dashboard = null;
let adminData = null;
let managerSignups = [];
let accessData = null;
let managerRequestDepartments = [];
let loadVersion = 0;

function renderDashboard() {
  const context = workspaceContext(dashboard);
  renderWorkspaceHeader(context);
  renderNavigation(context);
  renderPanelAccess(context);
  $("employee-charts").hidden = !context.employee;
  $("department-overview-grid").hidden = context.employee;
  $("overview-extra").hidden = context.employee;
  if (context.employee) {
    $("manager-request-panel").hidden = true;
    renderEmployeeOverview();
    printActivity.renderHistory();
    return;
  }
  renderReportLinks();
  renderAgents(context);
  renderQuotaSummary(context);
  renderRequests(context.canReviewAccounts);
  if (adminData) renderAdmin();
  if (accessData) portalAccounts.render();
  if (!context.admin) renderDepartmentOverview(context);
  if (context.manager) renderManagerNavigation(context);
  printActivity.render();
}

function showAccess(requirePasswordChange = false) {
  loadVersion++;
  liveUpdates.stop();
  quotaEditor.monitor(false);
  monitorActiveQueue(false);
  employeeActivity(false);
  overviewDashboard.reset();
  if ($("report-export").open) $("report-export").close();
  notifications.clear();
  access.reset(requirePasswordChange);
  portalAccounts.reset();
  printActivity.reset();
  $("employee-charts").replaceChildren();
  dashboard = null;
  adminData = null;
  accessData = null;
  managerRequestDepartments = [];
  managerSignups = [];
  $("workspace").hidden = true;
  $("access").hidden = false;
  if ($("profile-dialog").open) $("profile-dialog").close();
  if ($("request-dialog").open) $("request-dialog").close();
  history.replaceState(null, "", "#login");
  route();
}

async function load() {
  const version = ++loadVersion;
  liveUpdates.stop();
  try {
    await loadDashboard(version);
  } finally {
    if (dashboard && version === loadVersion) liveUpdates.start();
  }
}

async function loadDashboard(version) {
  let data;
  try {
    data = await request("/api/dashboard");
  } catch (error) {
    if (version !== loadVersion) return;
    if (error.code !== "PASSWORD_CHANGE_REQUIRED") throw error;
    showAccess(true);
    return;
  }
  if (version !== loadVersion) return;
  const requestDepartments = data.canApplyForManager && !data.managerRequestPending
    ? await request("/api/dashboard/manager-request/departments") : [];
  const hasManagementPage = Object.values(managementPages).some((codes) => hasGrant(data, ...codes));
  const [signups, summary, accounts, roles] = await Promise.all([
    hasGrant(data, "managers.review") ? request("/api/dashboard/account-requests") : [],
    hasManagementPage || hasGrant(data, "printjobs.view_all", "quotas.approve", "managers.review") ? request(adminPath()) : null,
    hasGrant(data, ...accountGrants) ? request(adminPath("/users")) : { accounts: [], identities: [] },
    hasGrant(data, ...roleGrants) ? request(adminPath("/roles")) : { roles: [], permissions: [], roleOptions: {} },
  ]);
  if (version !== loadVersion) return;
  managerRequestDepartments = requestDepartments;
  managerSignups = signups;
  adminData = summary;
  accessData = hasGrant(data, ...accountGrants, ...roleGrants) ? { ...accounts, ...roles } : null;
  notifications.clear();
  dashboard = data;
  renderDashboard();
  notifications.refresh();
  $("access").hidden = true;
  $("workspace").hidden = false;
  route();
}

const access = createAccess();
const portalAccounts = createPortalAccounts();
const printActivity = createPrintActivity();
const notifications = createNotifications();
const employeeActivity = createEmployeeActivity();
const adminJobs = createAdminJobs();
const quotaEditor = createQuotaEditor();
const printerDetails = createPrinterDetails();
const liveUpdates = createLiveUpdates();

$("sidebar-toggle").addEventListener("click", event => {
  const collapsed = $("workspace").classList.toggle("sidebar-hidden");
  const button = event.currentTarget;
  button.setAttribute("aria-expanded", String(!collapsed));
  button.title = collapsed ? "Show navigation" : "Hide navigation";
  button.setAttribute("aria-label", button.title);
});

bindReportExports();
bindRequestForms();
bindAdminForms();
bindAdminViews();
quotaEditor.reset();
window.addEventListener("hashchange", () => {
  text("auth-status", "");
  text("status", "");
  route();
});

route();
load().catch((error) => {
  if (error.status !== 401) text("auth-status", error.message);
});
