// Refresh data in place. Routing and form initialization belong to a foreground load.
function createLiveUpdates() {
  let timer, generation = 0, running = false;
  const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  const visible = id => !$(id).hidden;
  const editing = id => $(id).querySelector("form[data-editing], form:focus-within, details[open]");

  function stop() {
    generation++;
    clearTimeout(timer);
    running = false;
  }

  function start(delay = portalConfig.dashboardIntervalMs) {
    clearTimeout(timer);
    if (dashboard && !document.hidden && !running) timer = setTimeout(refresh, delay);
  }

  async function refresh() {
    if (running || !dashboard || document.hidden) return;
    const version = generation;
    running = true;
    try {
      const data = await request("/api/dashboard");
      if (version !== generation || document.hidden) return;
      if (data.username !== dashboard.username || data.role !== dashboard.role ||
          data.managedDepartmentId !== dashboard.managedDepartmentId ||
          changed(data.permissions, dashboard.permissions) ||
          data.managerRequestPending !== dashboard.managerRequestPending ||
          data.canApplyForManager !== dashboard.canApplyForManager) {
        await load();
        return;
      }
      if (visible("my-usage") || data.role === "employee") printActivity.refreshHistory();
      if (visible("activity") && data.role === "admin") adminJobs.render();
      if (visible("departments")) adminJobs.renderDepartment(true);

      const context = workspaceContext(data);
      const [summary, signups, accounts, roles] = await Promise.all([
        adminData ? request(adminPath()) : null,
        context.canReviewAccounts ? request("/api/dashboard/account-requests") : [],
        visible("users") && hasGrant(data, ...accountGrants) ? request(adminPath("/users")) : null,
        (visible("roles") || visible("users")) && hasGrant(data, ...roleGrants) ? request(adminPath("/roles")) : null,
      ]);
      if (version !== generation || document.hidden) return;
      const jobsChanged = changed(data.jobs, dashboard.jobs);
      const quotasChanged = changed(data.quotas, dashboard.quotas);
      const dataChanged = changed(data, dashboard);
      const summaryChanged = changed(summary, adminData) || changed(signups, managerSignups);
      const inventoryChanged = changed(summary?.departments, adminData?.departments) ||
        changed(summary?.printers, adminData?.printers) || changed(summary?.sites, adminData?.sites);
      // Preserve the session object used by the quota and profile monitors.
      Object.assign(dashboard, data);
      adminData = summary;
      managerSignups = signups;
      if (context.employee) {
        if (dataChanged) renderEmployeeOverview();
        return;
      }
      if (dataChanged) {
        if (quotasChanged && visible("quota")) quotaEditor.render();
        renderAgents(context);
        renderQuotaSummary(context, true);
        renderQuotaRequests();
        if (context.manager) {
          renderDepartmentOverview(context);
          if (visible("department-week")) $("department-week").innerHTML = overviewDashboard.weeklyUsage(data.departmentWeek);
          if (jobsChanged) printActivity.render();
        }
      }
      if (context.canReviewAccounts && summaryChanged) renderAccountRequests();
      if (summary && (summaryChanged || dataChanged)) {
        renderAdminAnalytics(true);
        renderSystemSummary(summary);
        if (!editing("approved-managers")) renderApprovedManagers(summary.managers);
        if (inventoryChanged) {
          if (!editing("admin-departments")) renderDepartments(summary.departments, true);
          adminJobs.refreshFilters();
        }
        if (!$("master-printers").querySelector("details[open]")) renderDiscovery();
      }
      if (accessData && accounts && !editing("portal-users") && changed(accessData.accounts, accounts.accounts)) {
        Object.assign(accessData, accounts);
        portalAccounts.refreshDirectory();
      }
      if (accessData && roles && $("save-role-permissions").disabled &&
          !$("role-permission-table").querySelector("input:disabled") && changed(accessData.roles, roles.roles)) {
        Object.assign(accessData, roles);
        renderRoleMatrix();
      }
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401 || error.code === "PASSWORD_CHANGE_REQUIRED") {
        showAccess(error.code === "PASSWORD_CHANGE_REQUIRED");
      } else {
        console.warn("Dashboard refresh failed. Retrying on the next interval.", error.message);
      }
    } finally {
      if (version === generation) {
        running = false;
        start();
      }
    }
  }

  $("system-settings-form").addEventListener("input", event => { event.currentTarget.dataset.editing = "true"; });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else if (dashboard) {
      start(0);
      notifications.refresh();
    }
  });
  return { start, stop };
}
