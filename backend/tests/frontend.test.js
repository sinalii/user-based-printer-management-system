const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function read(name) {
  return fs.readFileSync(path.join(__dirname, "../../frontend", name), "utf8");
}

function portal(globals = {}, start = false) {
  const context = vm.createContext({ URLSearchParams, ...globals });
  for (const [, file] of read("index.html").matchAll(/<script src="([^"]+)"/g)) {
    const script = new vm.Script(read(file), { filename: file });
    if (start || file !== "dashboard.js") script.runInContext(context);
  }
  return context;
}

test("role saves preview the change and submit the original grants for conflict detection", async () => {
  let accept = false, preview, body;
  const role = { name: "Manager", id: 2, accountCount: 2, permissions: ["users.view"] };
  const app = portal({
    window: { confirm(message) { preview = message; return accept; } },
    accessData: {
      roleOptions: { 2: ["users.view"] },
      permissions: [{ code: "users.view", description: "View users" }],
    },
  });
  app.element = () => ({
    children: [], append(child) { this.children.push(child); },
    setAttribute() {}, addEventListener(event, fn) { this[event] = fn; },
  });
  app.run = fn => fn();
  app.adminPath = path => path;
  app.request = async (_, options) => { body = options.body; };
  app.text = () => {};
  const save = {};
  app.dashboard = { permissions: ["permissions.manage"] };
  app.accessData.roles = [role];
  app.document = { getElementById: () => save, createElement: app.element };
  let input;
  app.table = (_, headers, rows) => { input = rows[0][2].children[0]; };
  app.accessData.permissions[0].accessType = "view";
  app.renderRoleMatrix();
  input.checked = false;
  input.change();
  assert.equal(save.disabled, false);
  await save.onclick();
  assert.match(preview, /2 assigned accounts/);
  assert.match(preview, /Revoke View users/);
  assert.equal(body, undefined);
  accept = true;
  await save.onclick();
  assert.deepEqual([...body.previousPermissions], ["users.view"]);
  assert.equal(body.permissions.length, 0);
  assert.equal(save.disabled, true);
});

test("printer summary retains inventory order and counts assigned printers", () => {
  const data = {
    printers: [{ id: "a", pages: "3", departmentId: 1 }, { id: "b", pages: "10" }],
    departments: [{ name: "Sales" }, { name: "IT" }],
    analytics: {
      printerStates: [{ id: "b", healthy: true }],
      departmentUsage: [{ department: "IT", pages: "13" }],
      approvals: [{ status: "pending", count: 2 }], decisions: [],
    },
  };
  const summary = portal().buildAdminAnalytics(data, 1);
  assert.equal(summary.pending, 3);
  assert.equal(summary.printedPages, 13);
  assert.equal(summary.printers[0].id, "a");
  assert.equal(summary.printers[1].healthy, true);
  assert.equal(summary.assigned, 1);
});

test("Printers combines management, inventory, agents and queue monitoring", () => {
  const html = read("index.html");
  const panel = html.split('id="master-printers" data-panel')[1].split("</main>")[0];
  for (const id of ["printer-metrics", "printer-inventory", "printer-analytics", "agent-table", "observations"]) {
    assert.ok(panel.includes(`id="${id}"`));
  }
  assert.doesNotMatch(html, /data-page="analytics"|id="analytics"/);
  const app = portal({ dashboard: { role: "admin", permissions: ["agents.view"] } });
  assert.ok(app.workspacePages({ admin: true }).pages["master-printers"]);
  assert.equal(vm.runInContext("adminAliases.analytics", app), "master-printers");
});

test("manager badges and admin overview distinguish agent and queue states", () => {
  const app = portal();
  app.badge = (_, label) => label;
  const printers = [
    { healthy: true, online: true }, { everConnected: true, online: false },
    { online: true, healthy: false }, { everConnected: false }, { agents: "0" },
  ];
  assert.deepEqual(printers.map(app.printerBadge),
    ["Available", "Agent disconnected", "Printer error", "Never connected", "Unmonitored"]);
  app.adminData = { analytics: {} };
  app.dashboard = { role: "admin", permissions: [] };
  for (const name of ["renderOverviewHeader", "renderQuotaUtilization", "renderPrintVolume",
    "renderTodayMetrics", "renderOperationalInsights", "renderRecentAudit", "renderDailyUsage"]) app[name] = () => {};
  app.renderQueueHealth = ({ counts, attention }) => {
    assert.deepEqual({ ...counts }, { available: 1, disconnected: 1, error: 1, never: 1, unmonitored: 1 });
    assert.equal(attention, 3);
  };
  app.renderAdminOverview(printers, 0);
});

test("admin site chart separates matching department names and handles zero confirmed usage", () => {
  const filters = { elements: { site: {}, departmentId: {}, queueId: {} } };
  const root = { addEventListener() {}, getElementById: () => filters };
  const host = { attachShadow: () => root, replaceChildren() {} };
  const dashboard = { role: "admin", permissions: ["printers.manage", "printjobs.view_all"] };
  const sites = [{ name: "North" }, { name: "South" }, { name: "Empty" }];
  const departments = sites.slice(0, 2).map(({ name }, id) =>
    ({ id, site: name, name: name + ".IT", localName: "IT" }));
  const app = portal({ dashboard, adminData: { analytics: {}, departments, sites },
    document: { getElementById: () => host }, clearTimeout() {} });
  app.renderOverviewHeader = () => {};
  const printers = [
    { departmentId: 0, name: "<Office>", pages: 120, printedLast30: 42, printedThisMonth: 3 },
    { departmentId: 0, name: "Desk", printedThisMonth: 1 },
    { departmentId: 1, name: "Other", printedThisMonth: 6 },
  ];
  app.renderAdminOverview(printers, 0);
  assert.match(root.innerHTML, /Monthly print usage.*>4<.*>Pages this month</s);
  assert.match(root.innerHTML, /75%/);
  assert.match(root.innerHTML, /&lt;Office&gt;/);
  const [siteCharts, ranking] = root.innerHTML.split("<h2>Print usage by printer</h2>");
  assert.doesNotMatch(siteCharts, />Other</);
  assert.match(ranking.split("</ol>")[0], />Other<.*South \/ IT.*width:100%.*&lt;Office&gt;.*width:50%.*>Desk</s);
  assert.match(siteCharts, /Overall usage by site.*North.*>4<.*South.*>6</s);
  assert.match(root.innerHTML, /Empty<small>0 depts/);
  assert.doesNotMatch(siteCharts, /shared reference/);
  dashboard.permissions.push("quotas.view");
  dashboard.quotas = [{ departmentId: 0, periodType: "monthly", allocated: 8, used: 4,
    startDate: "2000-01-01", endDate: "2099-12-31" }];
  app.renderAdminOverview(printers, 0);
  assert.doesNotMatch(root.innerHTML, /Print usage by department/);
  assert.match(root.innerHTML, /North.*>4<.*South.*>6</s);
  dashboard.quotas[0].normalPages = 3;
  app.renderAdminOverview(printers, 0);
  assert.match(root.innerHTML, /stroke="#b42338"/);
  assert.match(root.innerHTML, /Above normal monthly quota/);
  app.renderAdminOverview([], 0);
  assert.match(root.innerHTML, /No registered printers/);
  assert.doesNotMatch(root.innerHTML, /NaN|Infinity/);
});

test("document labels preserve specific titles without guessing a filename", () => {
  const app = portal();
  assert.equal(app.documentLabel({ documentName: "Minutes.docx" }), "Minutes.docx");
  assert.equal(app.documentLabel({ documentName: " Print Document " }), "Document name unavailable");
  assert.equal(app.documentLabel({}), "Document name unavailable");
});

test("quota blocks show a reason and zero printed pages", () => {
  const app = portal({ dashboard: { role: "admin" } });
  app.badge = (state, label) => [state, label];
  const job = { decision: "block", reason: "quota_exceeded", pages: 10, printedPages: null };
  assert.deepEqual(app.jobDecisionBadge(job), ["block", "Blocked (quota exceeded)"]);
  assert.equal(app.printedPageLabel(job), 0);
  assert.equal(app.printedPageLabel({ decision: "allow" }), 0);
  assert.match(app.printedPageReason(job), /Blocked.*quota exceeded/);
  assert.match(app.printedPageReason({ queueStatus: "Printing, PaperOut, Retained" }), /Out of paper/);
  assert.match(app.printedPageReason({ queueStatus: "Blocked" }), /Blocked/);
  assert.match(app.printedPageReason({ queueStatus: "Printing, Retained" }), /not confirmed/);
  assert.equal(app.printedPageReason({ printedPages: 3, queueStatus: "PaperOut" }), "");
  app.dashboard.role = "manager";
  assert.equal(app.printedPageLabel({ decision: "observed" }), 0);
  assert.equal(app.printedPageLabel(job), 0);
  assert.equal(app.confirmationDetail({ blockedJobs: "1", unconfirmedJobs: "4" }), "1 job blocked");
  assert.equal(app.confirmationDetail({ blockedJobs: "0" }), "0 jobs blocked");
  app.dashboard.role = "employee";
  assert.equal(app.printedPageLabel({ decision: "observed", printedPages: null }), 0);
  assert.equal(app.printedPageLabel({ decision: "allow", printedPages: 5 }), 5);
  assert.equal(app.printedPageLabel(job), 0);
});

test("manager printers show availability and last use in Sri Lanka time", () => {
  const app = portal();
  let headers, rows;
  app.text = () => {};
  app.badge = (_, label) => label;
  app.table = (_, columns, data) => { headers = columns; rows = data; };
  app.renderDepartmentPrinters([
    { name: "Office", healthy: true, lastActivity: "2026-12-16T09:06:15Z" },
    { name: "Spare", monitored: false, lastActivity: null },
  ], "manager");
  assert.deepEqual([...headers], ["Printer", "Status", "Last used (SLT)"]);
  assert.equal(rows[0][1], "Available");
  assert.match(rows[0][2], /(?:14|2):36/);
  assert.equal(rows[1][2], "No recorded use");
  app.renderDepartmentPrinters([{ name: "Office", healthy: true, pages: "6", blockedJobs: "2", unconfirmedJobs: "5" }], "manager", true);
  assert.deepEqual([...headers].slice(2,4), ["Printed pages", "Blocked jobs"]);
  assert.deepEqual([...rows[0]].slice(2,4), ["6", "2"]);
});

test("manager metrics use only the managed department's recorded usage", () => {
  const app = portal({ dashboard: { managedDepartmentId: 2, permissions: [], totals: { printedPages: "31", unconfirmedJobs: "1" } } });
  let cards;
  app.text = () => {};
  app.metrics = (_, rows) => { cards = Object.fromEntries(rows); };
  app.renderManagerMetrics("IT", [
    { departmentId: 1, period: "2026-12", allocated: 100, used: 99 },
    { departmentId: 2, period: "2026-12", allocated: 500, used: 20, reserved: 12 },
  ], "2026-12-16", []);
  assert.equal(cards["Printed pages this month"], "31");
  assert.equal(app.confirmationDetail({ unconfirmedJobs: "1" }), "1 job unconfirmed");
  assert.equal(app.confirmationDetail({ unconfirmedJobs: "0" }), "Confirmed by Windows");
  assert.equal(cards["Quota Used"], "20");
  assert.equal(cards["Remaining Quota"], "468");
});

test("employee contributions use the full monthly allocation and preserve overages", () => {
  const app = portal();
  app.element = (_, label) => ({ label, style: { setProperty() {} }, children: [],
    setAttribute() {}, addEventListener() {}, append(...children) { this.children.push(...children); } });
  const chart = app.contributionChart([1, 0, 750].map(printedPages =>
    ({ employee: "User", jobs: 1, printedPages })), { allocated: 600 });
  const plot = chart.children.at(-1).children[1];
  assert.deepEqual(plot.children.slice(1).map(column => column.children[2].label),
    ["0.17% of quota", "0% of quota", "125% of quota"]);
  assert.match(app.contributionChart([{ printedPages: 14 }]).children[1].label, /No active monthly quota/);
});

test("normal monthly quota warnings ignore reservations and keep extra pages available", () => {
  const app = portal();
  const quota = { normalPages: 600, allocated: 700, used: 600, reserved: 10,
    startDate: "2026-12-01", endDate: "2026-12-31" };
  assert.equal(app.overMonthlyQuota(quota), false);
  quota.used++;
  assert.equal(app.overMonthlyQuota(quota), true);
  assert.equal(app.quotaStatus(quota, "2026-12-29")[0], "Above normal quota");
  assert.equal(app.overMonthlyQuota({ ...quota, normalPages: null }), false);
  assert.equal(app.overMonthlyQuota({ ...quota, normalPages: 0 }), true);
  const totals = app.quotaTotals([quota, { allocated: 5000, used: 0, normalPages: 5000 }]);
  assert.equal(totals.overDepartments, 1);
  assert.equal(totals.allocated, 5700);
});

test("employee job ring centres printed pages while the segments count jobs", () => {
  const personalTotals = { jobs: 1, printedPages: "0", printed: 0, blocked: 0, held: 0 };
  const app = portal({ dashboard: { personalTotals, quotas: [], permissions: [] } });
  app.metrics = () => {};
  app.element = () => ({ append() {} });
  app.document = { getElementById: () => ({ replaceChildren() {} }) };
  let ring;
  app.managerRing = (value, caption, entries) => { ring = [value, caption, ...entries.map(e => e[1])]; };
  app.renderEmployeeOverview();
  assert.deepEqual(ring, ["0", "Printed pages", 0, 0, 0, 1]);
  Object.assign(personalTotals, { printedPages: "14", printed: 1 });
  app.renderEmployeeOverview();
  assert.deepEqual(ring, ["14", "Printed pages", 1, 0, 0, 0]);
});

test("employee quota ring compares personal pages with department usage and handles empty usage", () => {
  const app = portal();
  app.managerRing = (value, caption, entries) => ({ value, counts: Array.from(entries, entry => entry[1]) });
  const chart = app.employeeQuotaChart({ allocated: 600, personalPages: "15", used: 75, reserved: 5 });
  assert.equal(chart.value, "20%");
  assert.deepEqual(chart.counts, [15, 60, 5, 520]);
  const empty = app.employeeQuotaChart({ allocated: 600, personalPages: "0", used: 0, reserved: 0 });
  assert.equal(empty.value, "0");
  assert.deepEqual(empty.counts, [0, 0, 0, 600]);
});

test("manager quota chart separates reservations and shows excess without a negative slice", () => {
  const app = portal();
  app.managerRing = (value, caption, entries) => ({
    value, caption, counts: Array.from(entries, entry => entry[1]),
    append(message) { this.warning = message; },
  });
  app.element = (_, text) => text;
  const quota = { allocated: 1000, used: 340, reserved: 60 };
  const chart = app.managerQuotaChart(quota);
  assert.equal(chart.value, "40%");
  assert.deepEqual(chart.counts, [340, 60, 600]);
  const excess = app.managerQuotaChart({ ...quota, used: 1100 });
  assert.deepEqual(excess.counts, [1100, 60, 0]);
  assert.equal(excess.warning, "160 pages over limit");
});

test("monthly quota card separates printed and reserved pages across departments", () => {
  const totals = portal().quotaTotals([
    { allocated: 500, used: 20, reserved: 12 },
    { allocated: 250, used: 35 },
  ]);
  assert.equal(totals.used, 55);
  assert.equal(totals.reserved, 12);
  assert.equal(totals.allocated - totals.used - totals.reserved, 683);
});

test("quota periods handle Sunday, leap years and inclusive end dates", () => {
  const app = portal();
  assert.equal(app.currentQuotaPeriod("weekly", "2026-01-04"), "2025-12-29-W");
  assert.equal(app.quotaPeriodDates("2024-02")[1], "2024-02-29");
  const quota = { startDate: "2024-02-01", endDate: "2024-02-29", used: 11, allocated: 10 };
  assert.equal(app.quotaStatus(quota, "2024-02-29")[0], "Exceeded");
  assert.equal(app.quotaStatus(quota, "2024-03-01")[0], "Past");
});

test("job pagination ignores stale responses and revoked access", async () => {
  const nodes = {};
  const requests = [];
  const pages = [];
  let scheduled;
  const dashboard = { role: "admin", permissions: ["printjobs.view_all"] };
  const app = portal({
    document: {
      getElementById: id => nodes[id] ??= { value: "", addEventListener(event, handler) { this[event] = handler; } },
    },
    dashboard,
    setTimeout: callback => { scheduled = callback; }, clearTimeout() {},
  });
  app.request = url => new Promise(resolve => requests.push({ url, resolve }));
  app.table = () => {};
  app.text = (_, page) => pages.push(page);
  const jobs = app.createAdminJobs();
  jobs.render();
  const first = scheduled();
  nodes["job-next"].click();
  const second = scheduled();
  assert.match(requests[1].url, /offset=50$/);
  requests[1].resolve({ jobs: [], hasNext: false });
  await second;
  requests[0].resolve({ jobs: [], hasNext: true });
  await first;
  assert.equal(nodes["job-next"].disabled, true);
  jobs.reset();
  const third = scheduled();
  assert.match(requests[2].url, /offset=0$/);
  dashboard.permissions = [];
  requests[2].resolve({ jobs: [] });
  await third;
  assert.deepEqual(pages, ["Page 2"]);
});

test("portal starts with the declared HTML controls and routes password changes", async () => {
  const control = () => ({ value: "", addEventListener() {}, reset() {}, replaceChildren() {} });
  const nodes = new Map(Array.from(read("index.html").matchAll(/ id="([^"]+)"/g), match => [match[1], control()]));
  Object.assign(nodes.get("notifications-button"), { dataset: {}, setAttribute() {} });
  for (const id of ["signup", "login"]) {
    nodes.get(id).elements = { siteId: control(), departmentId: control() };
  }
  nodes.get("department-form").elements = { siteId: control() };
  nodes.get("printer-form").elements = { siteId: control(), departmentId: control() };
  nodes.get("quota-form").elements = {
    departmentId: control(), periodType: { ...control(), value: "monthly" },
    startDate: { ...control(), addEventListener(type, handler) { this[type] = handler; } },
    endDate: control(), allocated: control(), autoRenew: control(),
  };
  const app = portal({
    document: { getElementById: id => nodes.get(id), addEventListener() {} },
    window: { addEventListener() {} }, location: { hash: "#login" }, history: { replaceState() {} },
    clearTimeout,
    fetch: async () => ({ ok: false, status: 403, json: async () => ({ code: "PASSWORD_CHANGE_REQUIRED" }) }),
  }, true);
  const fields = nodes.get("quota-form").elements;
  fields.startDate.value = "2028-02-14";
  fields.startDate.change();
  assert.equal(fields.endDate.value, "2028-02-29");
  assert.equal(fields.endDate.readOnly, true);
  fields.periodType.value = "weekly";
  fields.startDate.change();
  assert.equal(fields.endDate.value, "2028-02-20");
  assert.equal(fields.endDate.readOnly, true);
  fields.autoRenew.checked = false;
  fields.startDate.change();
  assert.equal(fields.endDate.readOnly, false);
  assert.equal(nodes.get("login").hidden, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("change-password").hidden, false);
  assert.equal(nodes.get("login").hidden, true);
  app.showAccess();
  assert.equal(nodes.get("login").hidden, false);
  assert.equal(nodes.get("signup-prompt").hidden, false);
  assert.doesNotMatch(read("index.html").split('<form id="login">')[1].split("</form>")[0], /<select/);
  app.location.hash = "#employee";
  app.route();
  assert.equal(nodes.get("signup").hidden, false);
  assert.equal(nodes.get("signup-prompt").hidden, true);
  assert.equal(nodes.get("auth-title").textContent, "Sign up");
  app.location.hash = "#signup";
  app.route();
  assert.equal(nodes.get("auth-title").textContent, "Sign up");
});

test("print contribution opens that employee's monthly job history", async () => {
  const control = () => ({
    open: false, listeners: {},
    addEventListener(event, handler) { this.listeners[event] = handler; },
    replaceChildren() {},
    showModal() { this.open = true; },
  });
  const nodes = new Map(["employee-log", "employee-log-prev", "employee-log-next", "employee-log-jobs",
    "employee-log-title", "employee-log-summary", "employee-log-page"].map(id => [id, control()]));
  const app = portal({ dashboard: { role: "manager" }, document: { getElementById: id => nodes.get(id) } });
  let requested;
  app.request = async url => {
    requested = url;
    return { jobs: [], hasNext: false };
  };
  app.table = () => {};
  app.text = (id, value) => { nodes.get(id).textContent = value; };
  const activity = app.createEmployeeActivity();
  activity.showContribution({
    employeeKey: "user:42", employee: "Alex", owner: "alex", departmentId: 3,
    department: "IT", jobs: 2, printedPages: "8", blockedJobs: "1",
  });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(nodes.get("employee-log").open, true);
  assert.match(nodes.get("employee-log-summary").textContent, /1 job blocked/);
  const query = new URL(requested, "http://localhost").searchParams;
  assert.equal(query.get("employeeKey"), "user:42");
  assert.equal(query.get("departmentId"), "3");
  assert.equal(query.get("department"), "IT");
  assert.equal(query.get("offset"), "0");
});

test("opening notifications clears seen counts but keeps newly arrived notifications unread", async () => {
  const control = () => ({
    dataset: {}, children: [], listeners: {},
    addEventListener(event, handler) { this.listeners[event] = handler; },
    setAttribute() {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    showModal() { this.open = true; },
  });
  const ids = ["notifications-button", "notifications-read-all", "notifications",
    "notification-data", "notification-status", "notification-heading", "overview-dashboard", "notification-insights"];
  const nodes = new Map(ids.map(id => [id, control()]));
  const seen = { read: false, newAvailable: false, patches: [] };
  const app = portal({
    document: {
      getElementById: id => nodes.get(id),
      createElement: () => control(),
    },
    dashboard: { role: "manager" },
    setTimeout: () => 1,
    clearTimeout() {},
  });
  app.request = async (url, options = {}) => {
    if (options.method === "PATCH") {
      seen.patches.push(options.body.ids);
      seen.read = true;
      return;
    }
    return {
      enabled: true,
      items: [
        { notificationId: 1, title: "Existing", detail: "Existing alert", read: seen.read, active: true },
        ...(seen.newAvailable
          ? [{ notificationId: 2, title: "New", detail: "New alert", read: false, active: true }]
          : []),
      ],
    };
  };
  const notifications = app.createNotifications();
  await notifications.refresh();
  const button = nodes.get("notifications-button");
  const dialog = nodes.get("notifications");
  assert.equal(button.dataset.count, "1");

  button.listeners.click();
  assert.equal(button.dataset.count, undefined);
  dialog.open = false;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen.patches, [[1]]);

  seen.newAvailable = true;
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.dataset.count, "1");
});

test("account status preserves the priority of disabled and pending states", () => {
  const app = portal();
  const account = { accountEnabled: true, isSignupPending: true, needsEmployeeSignup: true };
  assert.equal(app.portalAccountStatus(account), "Pending approval");
  assert.equal(app.portalAccountStatus({ ...account, accountEnabled: false }), "Disabled");
});

test("workspace pages follow role, department assignment and grants", () => {
  const user = { role: "employee", permissions: ["printjobs.view_own", "quotas.request"] };
  const app = portal({ dashboard: user });
  const pages = () => app.workspacePages(app.workspaceContext(user)).pages;
  assert.deepEqual(Object.keys(pages()), ["overview"]);
  user.managedDepartmentId = 1;
  assert.ok(pages().requests);
  user.role = "manager";
  user.permissions.push("printjobs.view_department");
  assert.ok(pages().activity);
  assert.ok(pages()["my-usage"]);
  assert.equal(pages().users, undefined);
  user.permissions.push("users.view");
  assert.ok(pages().users);
});

test("department history requests only the selection and ignores late responses", async () => {
  const nodes = {};
  const dashboard = { role: "admin", permissions: ["printjobs.view_all"] };
  const app = portal({ dashboard, document: {
    getElementById: id => nodes[id] ??= { value: "", addEventListener() {}, querySelectorAll: () => [] },
  } });
  const pending = [];
  const tables = [];
  app.request = url => new Promise(resolve => pending.push({ url, resolve }));
  app.table = id => tables.push(id);
  app.text = () => {};
  const jobs = app.createAdminJobs();
  nodes["history-department"].value = "2";
  const first = jobs.renderDepartment();
  nodes["history-department"].value = "3";
  const second = jobs.renderDepartment();
  assert.match(pending[0].url, /departmentId=2&offset=0$/);
  assert.match(pending[1].url, /departmentId=3&offset=0$/);
  pending[1].resolve({ jobs: [], hasNext: false });
  await second;
  pending[0].resolve({ jobs: [], hasNext: true });
  await first;
  assert.deepEqual(tables, ["department-jobs"]);
  assert.equal(nodes["department-next"].disabled, true);
  dashboard.permissions = [];
  await jobs.renderDepartment();
  assert.equal(nodes["department-history"].hidden, true);
  assert.equal(pending.length, 2);
});

test("admin audit viewing and report downloads have separate routes", () => {
  const dashboard = { role: "admin", permissions: ["audit.view"] };
  const app = portal({ dashboard });
  const pages = () => app.workspacePages(app.workspaceContext(dashboard)).pages;
  assert.ok(pages().audit);
  assert.equal(pages().reports, undefined);
  dashboard.permissions = ["audit.export"];
  assert.equal(pages().audit, undefined);
  assert.equal(pages().reports[0], "Reports");
  dashboard.permissions = ["reports.export", "reports.view_department"];
  assert.ok(pages().reports);
});

test("admin insights show actionable counts, valid destinations and empty states", () => {
  const dashboard = { role: "admin", permissions: ["printjobs.view_all", "quotas.manage",
    "quotas.approve", "managers.review", "agents.view"] };
  const today = { blocked: 2, quotaExceptions: 1 };
  const analytics = { today, printerStates: [], departmentUsage: [], decisions: [],
    approvals: [{ status: "pending", count: 3 }] };
  const adminData = { analytics, printers: [{ agents: 1, healthy: false, pages: 0 }], departments: [] };
  let items;
  const app = portal({ dashboard, adminData, document: {
    getElementById(id) {
      assert.equal(id, "operational-insights");
      return { replaceChildren(...children) { items = children; } };
    },
    createElement() { return { append(...children) { this.children = children; } }; },
  } });
  for (const name of ["renderOverviewHeader", "renderQueueHealth", "renderQuotaUtilization",
    "renderPrintVolume", "renderTodayMetrics", "renderRecentAudit", "renderDailyUsage"]) app[name] = () => {};
  const summary = app.buildAdminAnalytics(adminData, 1);
  app.renderAdminOverview(summary.printers, summary.pending);
  const pages = app.workspacePages(app.workspaceContext(dashboard)).pages;
  assert.deepEqual(items.map(item => item.children[0].textContent), [
    "Blocked jobs today · 2", "Quota exceptions today · 1", "Pending approvals · 4", "Queues needing attention · 1",
  ]);
  const links = items.map(item => item.children[1].href);
  assert.deepEqual(links, ["#activity", "#quota", "#requests", "#master-printers"]);
  for (const link of links) assert.ok(pages[link.slice(1)]);
  today.blocked = today.quotaExceptions = 0;
  app.renderAdminOverview([{ agents: 1, healthy: true }], 0);
  assert.equal(items[0].textContent, "No current operational alerts.");
  app.renderAdminOverview([], 0);
  assert.equal(items[0].textContent, "Register a printer to begin monitoring.");
});

test("quota page refreshes confirmed usage and ignores late responses after navigation", async () => {
  const control = { value: "monthly", addEventListener() {} };
  control.elements = { periodType: control, startDate: control, autoRenew: control };
  const dashboard = { permissions: ["quotas.manage"], quotas: [] };
  let next, resolve, displayed;
  const app = portal({
    dashboard, document: { hidden: false, getElementById: () => control },
    setTimeout(fn, ms) { assert.equal(ms, 15000); next = fn; },
    clearTimeout() { next = null; },
  });
  app.submit = app.metrics = app.text = app.badge = () => {};
  app.element = () => control;
  app.quotaUsageBar = q => q.used;
  app.table = (_, headings, rows) => { displayed = rows[0][5]; };
  app.request = () => new Promise(done => { resolve = done; });
  const editor = app.createQuotaEditor();
  editor.monitor(true);
  const plan = { department: "Finance", periodType: "monthly", period: "2026-12",
    startDate: "2026-12-01", endDate: "2026-12-31", allocated: 1000, used: 22 };
  resolve([plan]);
  await new Promise(setImmediate);
  assert.equal(displayed, 22);
  const pending = next();
  editor.monitor(false);
  resolve([{ ...plan, used: 23 }]);
  await pending;
  assert.equal(displayed, 22);
  assert.equal(next, null);
});

test("live updates refresh manager charts and jobs, pause in hidden tabs and discard late results", async () => {
  const dashboard = { role: "manager", username: "alex", permissions: [], jobs: [], departmentWeek: [] };
  const week = { hidden: false };
  let callback, delay, visibility, resolve, notifications = 0, charts = 0, jobs = 0;
  const app = portal({
    dashboard, adminData: null, accessData: null, managerSignups: [],
    document: {
      getElementById: id => id === "department-week" ? week : { hidden: true, addEventListener() {} },
      addEventListener(name, handler) { if (name === "visibilitychange") visibility = handler; },
    },
    setTimeout(fn, ms) { callback = fn; delay = ms; },
    clearTimeout() { callback = null; },
    notifications: { refresh() { notifications++; } },
    printActivity: { render() { jobs++; } },
  });
  app.request = () => new Promise(done => { resolve = done; });
  app.renderAgents = app.renderQuotaSummary = app.renderQuotaRequests = () => {};
  app.renderDepartmentOverview = () => { charts++; };
  const updates = app.createLiveUpdates();
  updates.start();
  assert.equal(delay, 15000);
  const first = callback();
  resolve({ ...dashboard, jobs: [{ jobId: "new" }], departmentWeek: [{ day: "2026-12-30", pages: 42 }] });
  await first;
  assert.equal(charts, 1);
  assert.equal(jobs, 1);
  assert.match(week.innerHTML, /42 pages/);
  app.document.hidden = true;
  visibility();
  assert.equal(callback, null);
  app.document.hidden = false;
  visibility();
  assert.equal(delay, 0);
  assert.equal(notifications, 1);
  const pending = callback();
  updates.stop();
  resolve({ ...dashboard, jobs: [] });
  await pending;
  assert.equal(dashboard.jobs.length, 1);
  assert.equal(callback, null);
});

test("live updates refresh employee history without redrawing unchanged charts", async () => {
  const dashboard = { role: "employee", permissions: [], personalTotals: { printedPages: 2 } };
  let callback, charts = 0, history = 0;
  const app = portal({
    dashboard, adminData: null, accessData: null, managerSignups: [],
    document: { getElementById: () => ({ hidden: true, addEventListener() {} }), addEventListener() {} },
    setTimeout(fn) { callback = fn; }, clearTimeout() {},
    printActivity: { refreshHistory() { history++; } },
  });
  app.renderEmployeeOverview = () => { charts++; };
  app.request = async () => ({ ...dashboard, personalTotals: { printedPages: 5 } });
  app.createLiveUpdates().start();
  await callback();
  await callback();
  assert.equal(history, 2);
  assert.equal(charts, 1);
  assert.equal(dashboard.personalTotals.printedPages, 5);
});

test("active queue refreshes visible jobs and stops on navigation", async () => {
  const calls = [], renders = [];
  let next;
  const app = portal({
    document: { hidden: false, getElementById: () => ({ replaceChildren() {} }) },
    setTimeout(fn, delay) { assert.equal(delay, 1000); next = fn; },
    clearTimeout() { next = null; },
  });
  app.text = () => {};
  app.badge = state => ({ state });
  app.table = (_, headings, rows) => renders.push(rows.map(row => row.at(-1).state));
  app.request = async path => {
    calls.push(path);
    return calls.length === 1 ? [{ state: "printing", live: true }] : [];
  };
  app.monitorActiveQueue(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0], "/api/dashboard/admin/active-queue");
  assert.equal(renders[0][0], "printing");
  app.document.hidden = true;
  await next();
  assert.equal(calls.length, 1);
  app.document.hidden = false;
  await next();
  assert.equal(renders[1].length, 0);
  app.monitorActiveQueue(false);
  assert.equal(next, null);
});

test("admin utilization separates overlapping limits and unconfirmed pages", () => {
  const plan = { startDate: "2026-12-01", endDate: "2026-12-31", periodType: "monthly",
    used: 8, reserved: 3, allocated: 600, observedPages: 21 };
  const groups = portal().activeQuotaGroups([plan, { ...plan, periodType: "daily", allocated: 20 },
    { ...plan, endDate: "2026-12-17" }, { ...plan, startDate: "2026-12-19" }], "2026-12-18");
  assert.deepEqual(Array.from(groups, g => g.type), ["monthly", "daily"]);
  assert.deepEqual({ ...groups[0].totals }, { used: 8, reserved: 3, allocated: 600, observedPages: 21 });
  assert.equal(groups[1].totals.allocated, 20);
});

test("manager daily activity groups accounts across the whole SLT day only", () => {
  const job = { employeeKey: "user:1", employeeName: "Alex", createdAt: "2026-12-17T18:30:00Z" };
  const groups = portal().dailyEmployeeGroups([
    { ...job, createdAt: "2026-12-18T18:30:00Z" },
    { ...job, employeeKey: "user:2", createdAt: "2026-12-18T18:29:59Z" },
    ...Array(101).fill(job),
    { ...job, createdAt: "2026-12-17T18:29:59Z" },
  ], "2026-12-18");
  assert.deepEqual(Array.from(groups, group => group.entries.length), [1, 101]);
});
