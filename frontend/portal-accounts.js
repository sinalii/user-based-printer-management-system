function portalAccountStatus(account) {
  if (!account.accountEnabled) return "Disabled";
  if (account.workEmail && !account.rosterActive) return "No matched assignment";
  if (account.isSignupPending) return "Pending approval";
  if (account.needsEmployeeSignup && (!account.role || account.role === "employee")) return "Awaiting employee signup";
  if (account.needsTemporaryPassword && account.workEmail) return "Password change pending";
  return account.role ? "Active" : "No role assigned";
}

function createPortalAccounts() {
  const roleSelect = $("portal-role-filter");
  const search = $("portal-user-search");
  const form = $("portal-user-form");

  let editingPortalUser = null;

  function eligibleForAdmin(account) {
    return account.role && account.role !== "admin" && account.username !== dashboard.username &&
      account.workEmail && account.accountEnabled && account.rosterActive && !account.isSignupPending &&
      !account.needsTemporaryPassword && !account.needsEmployeeSignup;
  }

  function toggleManagerDepartments() {
    const selectedId = Number(form.elements.roleId.value);
    const selected = accessData.roles.find(({ id }) => id === selectedId);
    const manager = selected?.role === "manager";
    const administrator = selected?.role === "admin";
    const picking = administrator && !editingPortalUser;
    const picker = form.elements.adminAccountId;
    picker.disabled = picker.closest("label").hidden = !picking;
    if (picking) {
      const accounts = accessData.accounts.filter(eligibleForAdmin);
      picker.replaceChildren(new Option(accounts.length ? "Select an account" : "No eligible accounts", ""),
        ...accounts.map(a => new Option(a.username + " (" + a.workEmail + ")", String(a.id))));
    }
    form.elements.rosterUsername.disabled = $("portal-user-identity").hidden = picking || Boolean(editingPortalUser);
    for (const key of ["displayName", "accountEnabled"]) {
      const field = form.elements[key];
      field.disabled = field.closest("label").hidden = picking || (key !== "accountEnabled" && dashboard.role !== "admin");
    }
    if (!editingPortalUser) text("portal-user-heading", picking ? "Grant administrator access" : "Add portal account");
    const issuesPassword = dashboard.role === "admin" &&
      (editingPortalUser ? editingPortalUser.roleId !== selectedId : manager || administrator);
    $("portal-password-note").hidden = !issuesPassword;
    text("portal-password-note", (administrator ? "Administrator access applies across all departments. " : "") +
      "Saving generates an 8-character temporary password. The account must be active to sign in.");
    form.elements.departmentId.disabled = administrator;
    form.elements.departmentId.closest("label").hidden = administrator;
    form.elements.departmentId.required = manager;
    text("portal-department-label", manager ? "Managed department" : "Assigned department");
    form.elements.departmentId.options[0].text = manager ? "Select department" : "Use roster department";
  }

  function renderPortalUserForm() {
    const account = editingPortalUser;
    $("admin-promotion-help").hidden = Boolean(account) || dashboard.role !== "admin" ||
      !hasGrant(dashboard, "users.update") || !hasGrant(dashboard, "roles.assign");
    form.closest("section").hidden = !account &&
      !(hasGrant(dashboard, "users.create") && hasGrant(dashboard, "roles.assign"));
    const identities = [new Option("Select an employee", ""), ...accessData.identities.map((identity) =>
      new Option(identity.username + " (" + identity.email + ")", identity.username))];
    text("portal-user-heading", account ? "Edit " + account.username : "Add portal account");
    form.elements.displayName.value = account?.displayName ?? "";
    form.elements.rosterUsername.required = !account;
    form.elements.rosterUsername.replaceChildren(...identities);
    form.elements.accountEnabled.value = String(account?.accountEnabled ?? true);
    $("portal-user-cancel").hidden = !account;
    form.elements.roleId.replaceChildren(...accessData.roles.filter(({ role }) => {
      if (role === "admin") return dashboard.role === "admin" && hasGrant(dashboard, "users.update") &&
        hasGrant(dashboard, "roles.assign") && (!account || account.role === "admin" || eligibleForAdmin(account));
      return Boolean(account) || role === "employee" || (dashboard.role === "admin" && role === "manager");
    })
      .map(({ id, name }) => new Option(name, String(id))));
    const employee = accessData.roles.find(({ role }) => role === "employee");
    form.elements.roleId.value = String(account?.roleId ?? employee?.id ?? "");
    form.elements.departmentId.replaceChildren(new Option("Use roster department", ""),
      ...adminData.departments.map(({ id, name }) => new Option(name, id, false, account?.departmentId === id)));
    toggleManagerDepartments();
  }

  let issuedUserId;
  const dialog = $("temporary-password-dialog");
  const issued = $("issued-temporary-password");
  const savePassword = $("save-temporary-password");
  const closePassword = $("close-temporary-password");

  function showTemporaryPassword({ id, email, temporaryPassword, accountEnabled = true }) {
    issuedUserId = id;
    issued.readOnly = !accountEnabled;
    savePassword.hidden = true;
    closePassword.textContent = "Done";
    text("temporary-password-status", accountEnabled ? "This password is active. You can edit it here." :
      "This account is disabled. Activate it in Users & Access before the user can sign in.");
    text("temporary-password-instructions", "Share this password securely with " + email + ". They must change it at first sign-in.");
    $("issued-temporary-password").value = temporaryPassword;
    $("temporary-password-dialog").showModal();
    $("issued-temporary-password").select();
  }

  function accountIconButton(account, action) {
    const editing = action === "edit";
    const label = editing ? "Edit access" : "Deactivate";
    const button = element("button", "", "account-icon " + action);
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label + " for " + account.username);
    button.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      ${editing ? '<path d="M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4"/>'
        : '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>'}
    </svg>`;
    return button;
  }

  function portalUserActions(account, edit) {
    const actions = element("div", "", "actions");
    const protectedAccount = account.role === "admin" && dashboard.role !== "admin";
    const canEdit = hasGrant(dashboard, "users.update") && hasGrant(dashboard, "roles.assign");
    if (canEdit && !protectedAccount) actions.append(edit);
    if (dashboard.role === "admin" && hasGrant(dashboard, "users.update") && !account.accountEnabled &&
        account.workEmail && !account.isSignupPending && account.username !== dashboard.username) {
      const activate = element("button", "Activate");
      activate.type = "button";
      activate.addEventListener("click", () => run(async () => {
        await request(adminPath("/users/" + account.id + "/activate"), { method: "PATCH" });
        await load();
        text("status", "Account activated.");
      }, "status", [activate]));
      actions.append(activate);
    }
    if (hasGrant(dashboard, "users.deactivate") && !protectedAccount && account.workEmail &&
        account.accountEnabled && !account.isSignupPending && account.username !== dashboard.username) {
      const deactivate = accountIconButton(account, "deactivate");
      deactivate.addEventListener("click", () => run(async () => {
        await request(adminPath("/users/" + account.id + "/deactivate"), { method: "PATCH" });
        await load();
        text("status", "Account deactivated.");
      }, "status", [deactivate]));
      actions.append(deactivate);
    }
    if (dashboard.role === "admin" && canEdit && !protectedAccount && account.accountEnabled && account.rosterActive &&
        !account.isSignupPending && account.username !== dashboard.username &&
        ["manager", "admin"].includes(account.role) && account.needsTemporaryPassword) {
      const issue = element("button", "Issue temporary password");
      issue.type = "button";
      issue.addEventListener("click", () => run(async () => {
        if (!confirm("Replace the password for " + account.email + " and sign them out?")) return;
        const credentials = await request(adminPath("/users/" + account.id + "/temporary-password"), { method: "POST", body: {} });
        showTemporaryPassword(credentials);
        await load();
      }, "status", [issue]));
      actions.append(issue);
    }
    return actions;
  }

  function portalDepartmentCell(account) {
    if (account.department) return account.department;
    if (account.role === "admin") return null;
    const canAssign = hasGrant(dashboard, "users.update") && (dashboard.role === "admin" ||
      (account.username !== dashboard.username &&
        (account.role !== "manager" || hasGrant(dashboard, "roles.assign"))));
    if (!canAssign || !adminData.departments.length) return null;

    const select = document.createElement("select");
    select.required = true;
    select.setAttribute("aria-label", "Department for " + account.username);
    select.append(new Option("Select department", ""), ...adminData.departments.map(({ id, name }) => new Option(name, id)));
    return adminForm(select, "Save", async () => {
      await request(adminPath("/users/" + account.id + "/department"), {
        method: "PATCH", body: { departmentId: Number(select.value) },
      });
      await load();
      text("status", "Department assigned to " + account.username + ".");
    });
  }

  function renderPortalAccounts() {
    if (!accessData || !dashboard) return;
    const term = search.value.trim().toLowerCase();
    const roleFilter = roleSelect.value;
    const roleLabels = new Map(accessData.roles.map(({ id, name }) => [id, name]));
    table("portal-users", ["User ID", "Name", "Username", "Email", "Department", "Role", "Status", "Action"],
      accessData.accounts.filter((account) => (!roleFilter || account.roleId === Number(roleFilter)) &&
        [account.id, account.displayName, account.username, account.email, account.department].some((value) => String(value ?? "").toLowerCase().includes(term))
      ).map((account) => {
        const edit = accountIconButton(account, "edit");
        edit.disabled = !account.workEmail || Boolean(account.isSignupPending) || account.username === dashboard.username;
        edit.addEventListener("click", () => {
          editingPortalUser = account;
          renderPortalUserForm();
          $("portal-user-heading").scrollIntoView({ block: "nearest" });
        });
        return [account.id, account.displayName, account.username, account.email, portalDepartmentCell(account),
          roleLabels.get(account.roleId) ?? (account.role ? titleCase(account.role) : null),
          portalAccountStatus(account),
          portalUserActions(account, edit)];
      }), "No portal accounts have been configured.");
  }

  function renderPortalAccess() {
    const filter = roleSelect;
    const selectedRole = filter.value;
    filter.replaceChildren(new Option("All roles", ""), ...accessData.roles.map(({ id, name }) => new Option(name, String(id))));
    if (accessData.roles.some(({ id }) => id === Number(selectedRole))) filter.value = selectedRole;
    renderPortalAccounts();
    renderPortalUserForm();
    renderRoleMatrix();
  }

  const searchToggle = $("portal-search-toggle");
  function setSearchOpen(open) {
    search.hidden = !open;
    searchToggle.setAttribute("aria-expanded", String(open));
    searchToggle.title = open ? "Clear and close search" : "Find users";
    searchToggle.setAttribute("aria-label", searchToggle.title);
    if (!open && search.value) {
      search.value = "";
      renderPortalAccounts();
    }
    (open ? search : searchToggle).focus();
  }
  searchToggle.addEventListener("click", () => setSearchOpen(search.hidden));
  search.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      setSearchOpen(false);
    }
  });
  search.addEventListener("input", renderPortalAccounts);
  roleSelect.addEventListener("change", renderPortalAccounts);
  issued.addEventListener("input", () => {
    savePassword.hidden = false;
    closePassword.textContent = "Discard changes";
    text("temporary-password-status", "Save your changes before sharing the new password.");
  });
  closePassword.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => {
    if (closePassword.disabled) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    issued.value = "";
    issuedUserId = null;
  });
  submit("edit-temporary-password", "temporary-password-status", async ({ temporaryPassword }) => {
    if (!issuedUserId || savePassword.hidden || issued.readOnly) return;
    issued.readOnly = closePassword.disabled = true;
    try {
      await request(adminPath("/users/" + issuedUserId + "/temporary-password"), {
        method: "POST", body: { temporaryPassword },
      });
      savePassword.hidden = true;
      closePassword.textContent = "Done";
      text("temporary-password-status", "Password saved. Share it securely with the user.");
      issued.select();
    } finally {
      issued.readOnly = closePassword.disabled = false;
    }
  });
  $("portal-user-cancel").addEventListener("click", () => {
    editingPortalUser = null;
    renderPortalUserForm();
  });
  $("portal-user-role").addEventListener("change", toggleManagerDepartments);
  submit("portal-user-form", "status", async ({ adminAccountId, rosterUsername, roleId, accountEnabled, departmentId, displayName }) => {
    const body = {
      rosterUsername, displayName, accountEnabled: accountEnabled === "true",
      roleId: Number(roleId),
      departmentId: departmentId ? Number(departmentId) : null,
    };
    const selected = accessData.roles.find(role => role.id === body.roleId);
    let target = editingPortalUser;
    if (!target && selected?.role === "admin") {
      target = accessData.accounts.find(a => a.id === Number(adminAccountId) && eligibleForAdmin(a));
      if (!target) throw new Error("Select an active account that has completed sign-in setup.");
      body.accountEnabled = true;
    }
    if (target && selected && (selected.role === "admin") !== (target.role === "admin")) {
      const grant = selected.role === "admin";
      const user = target.username + " (" + target.workEmail + ")";
      if (grant && !body.accountEnabled) throw new Error("Keep the account active to grant administrator access.");
      const question = grant
        ? "Grant administrator access to " + user + "?\n\nThis replaces their current role and gives them control over users, budgets and settings across all departments."
        : "Revoke administrator access for " + user + " and change their role to " + selected.name + "?";
      if (!confirm(question + "\n\nThe user will be signed out of all sessions and receive a new temporary password from you.")) return;
      body.adminChange = grant ? "grant" : "revoke";
    }
    const path = target ? "/users/" + target.id : "/users";
    const credentials = await request(adminPath(path), { method: target ? "PUT" : "POST", body });
    if (credentials?.temporaryPassword) showTemporaryPassword(credentials);
    editingPortalUser = null;
    await load();
    text("status", !body.accountEnabled ? "Account saved as disabled. Activate it before sign-in." :
      credentials?.temporaryPassword ? "Access saved. Share the temporary password securely with the user." :
      credentials?.employeeSignup ? "Employee account added. Ask them to sign up with their work email for approval." : "User access saved.");
  });

  function reset() {
    editingPortalUser = null;
    if (dialog.open) dialog.close();
  }

  return { render: renderPortalAccess, refreshDirectory: renderPortalAccounts, reset };
}
