const portalConfig = Object.freeze({
  timeZone: "Asia/Colombo",
  // Page sizes must match the fixed limits in admin-analytics.js and dashboard.js.
  adminPageSize: 50,
  historyPageSize: 20,
  recentJobLimit: 20,
  searchDelayMs: 180,
  filterDelayMs: 200,
  notificationIntervalMs: 60_000,
  overviewLimit: 5,
});

const decisionLabel = Object.freeze({ allow: "Allowed", block: "Blocked", hold: "Held", observed: "Observed" });
const dayFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: portalConfig.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
});

﻿const adminPages = {
  overview: ["Dashboard", "Review print operations across departments."],
  activity: ["Print Jobs", "Review the latest print decisions."],
  analytics: ["Printers & Analytics", "Track recorded print volume and queue activity."],
  quota: ["Budget Quota Allocation", "Create daily, weekly, or monthly plans and review department usage."],
  "quota-create": ["Budget Quota Plan", "Set a shared daily, weekly, or monthly page allowance."],
  users: ["Users & Access", "Add employees from the workstation roster and assign roles."],
  roles: ["Roles & Access", "Configure permissions for the predefined roles."],
  requests: ["Approvals", "Review department requests for additional print quota."],
  policies: ["Print Policies", "Set page limits for central print decisions."],
  audit: ["Audit Log", "Review recent administrative events."],
  reports: ["Reports & Audit", "Download reports and review administrative events."],
  settings: ["Settings", "Review directory, connection, and endpoint configuration."],
  departments: ["Departments", "Manage the department master list."],
  "master-printers": ["Printers", "Review installations and manage print queues."],
};

const adminAliases = { dashboard: "overview", jobs: "activity", printers: "analytics", approvals: "requests", "manager-accounts": "requests", agents: "analytics" };
const managementPages = {
  analytics: ["agents.view", "agents.manage", "printers.manage"],
  quota: ["quotas.manage"],
  "quota-create": ["quotas.manage"],
  users: ["users.view", "users.create", "users.update", "users.deactivate"],
  roles: ["roles.view", "roles.assign", "permissions.manage"],
  departments: ["departments.manage", "departments.view"],
  "master-printers": ["printers.manage", "agents.manage"],
  policies: ["policies.view", "policies.manage"],
  reports: ["audit.view", "audit.export", "reports.view_all"],
  settings: ["system.settings.manage"],
};
const accountGrants = managementPages.users;
const roleGrants = managementPages.roles;
const jobGrants = ["printjobs.view_all", "printjobs.view_department", "printjobs.view_own"];
const hasGrant = (user, ...codes) => codes.some((code) => user?.permissions.includes(code));
const roleLabels = { admin: "Administrator", executive: "Executive Viewer", manager: "Department Manager", employee: "Employee" };
const hasPersonalPage = (user) => ["admin", "manager", "executive"].includes(user?.role);
const canExportUsage = (user) => hasGrant(user, "reports.export") &&
  hasGrant(user, "reports.view_all", "reports.view_department", "reports.view_own");

const canOpenAdminReports = (user) => canExportUsage(user) || hasGrant(user, "audit.export", "reports.view_all");
