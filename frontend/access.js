function createAccess() {
  let passwordChangeRequired = false;
  let employeeEmail = "";

  function render(hash) {
    const mode = passwordChangeRequired ? "change" : hash === "signup" ? "signup" : hash === "employee" ? "employee" : "login";
    $("login").hidden = mode !== "login";
    $("signup").hidden = mode !== "signup";
    $("change-password").hidden = mode !== "change";
    $("employee-email").hidden = mode !== "employee" || Boolean(employeeEmail);
    $("employee-password").hidden = mode !== "employee" || !employeeEmail;
    $("employee-link").hidden = mode !== "login";
    $("login-link").hidden = mode === "login" || mode === "change";
    $("signup-link").hidden = mode !== "login";
    text("auth-title", { login: "Sign in", signup: "Request manager access", employee: "Set up employee access", change: "Change your temporary password" }[mode]);
    text("auth-description", {
      login: "Sign in with your work email and portal password.",
      signup: "An administrator reviews manager access requests.",
      employee: employeeEmail ? "Enter the code from your work email and choose your portal password." : "Use the work email listed for your assigned PC.",
      change: "Choose a new password before opening your workspace.",
    }[mode]);
    if (mode === "signup") loadSignupDepartments().catch((error) => text("auth-status", error.message));
  }

  function reset(requirePasswordChange = false) {
    passwordChangeRequired = requirePasswordChange;
    resetEmployee();
  }

  function resetEmployee() {
    employeeEmail = "";
    $("employee-password").reset();
  }

  submit("login", "auth-status", async (body, form) => {
    await request("/api/auth/login", { method: "POST", body });
    form.reset();
    await load();
  });
  async function loadSignupDepartments() {
    const select = $("signup").elements.departmentId;
    if (select.options.length > 1) return;
    const departments = await request("/api/auth/signup/departments");
    select.replaceChildren(new Option("Select department", ""), ...departments.map(({ id, name }) => new Option(name, id)));
  }

  submit("signup", "auth-status", async ({ email, password, confirmation, departmentId }, form) => {
    if (password !== confirmation) throw new Error("Passwords must match.");
    await request("/api/auth/signup", { method: "POST", body: {
      email, password, role: "manager", departmentId: Number(departmentId),
    } });
    form.reset();
    history.replaceState(null, "", "#login");
    route();
    text("auth-status", "Sign in with the password you chose to find your request reference for the administrator.");
    $("login").elements.username.value = email.trim();
  });

  async function sendEmployeeCode(email) {
    await request("/api/auth/employee/code", { method: "POST", body: { email } });
    text("auth-status", "If this address is eligible, check your work inbox for a code.");
  }

  submit("employee-email", "auth-status", async ({ email }) => {
    await sendEmployeeCode(email);
    employeeEmail = email.trim();
    $("employee-password").elements.email.value = employeeEmail;
    route();
    $("employee-password").elements.code.focus();
  });

  submit("employee-password", "auth-status", async ({ code, password, confirmation }) => {
    if (password !== confirmation) throw new Error("Passwords must match.");
    await request("/api/auth/employee/password", { method: "POST", body: { email: employeeEmail, code, password } });
    const verifiedEmail = employeeEmail;
    showAccess();
    $("login").elements.username.value = verifiedEmail;
    text("auth-status", "Password set. Sign in with your work email and new password.");
  });
  $("resend-employee-code").addEventListener("click", () => run(() => sendEmployeeCode(employeeEmail), "auth-status", [$("resend-employee-code")]));

  $("open-profile").addEventListener("click", () => run(async () => {
    const account = dashboard;
    $("profile-security").hidden = true;
    text("signout-status", "");
    text("profile-load-status", "Loading profile?");
    $("profile-dialog").showModal();
    const profile = await request("/api/dashboard/profile");
    if (!$("profile-dialog").open || dashboard !== account) return;
    text("profile-load-status", "");
    text("profile-name", profile.name);
    text("profile-id", profile.employeeId || "Not assigned");
    text("profile-email", profile.email || "Not provided");
    text("profile-department", profile.department || "Not assigned");
    text("profile-role", roleLabels[profile.role] || profile.role);
    text("profile-state", profile.enabled ? "Active" : "Disabled");
    $("profile-security").hidden = !profile.localPassword;
  }, "profile-load-status", [$("open-profile")]));
  $("close-profile").addEventListener("click", () => $("profile-dialog").close());
  $("profile-dialog").addEventListener("close", () => {
    $("profile-password").reset();
    $("profile-security").open = false;
    text("profile-status", "");
    $("profile-dialog").querySelectorAll("dd").forEach(field => { field.textContent = ""; });
  });

  async function changePortalPassword({ currentPassword, password, confirmation }, form) {
    if (password !== confirmation) throw new Error("Passwords must match.");
    await request("/api/auth/change-password", { method: "POST", body: { currentPassword, password } });
    form.reset();
    showAccess();
    text("auth-status", "Password changed. Sign in with your new password.");
  }
  submit("change-password", "auth-status", changePortalPassword);
  submit("profile-password", "profile-status", changePortalPassword);
  $("cancel-password-change").addEventListener("click", () => run(async () => {
    await request("/api/auth/logout", { method: "POST", body: {} });
    $("change-password").reset();
    showAccess();
  }, "auth-status"));
  $("signout").addEventListener("click", () => run(async () => {
    await request("/api/auth/logout", { method: "POST", body: {} });
    showAccess();
    text("auth-status", "");
  }, "signout-status", [$("signout")]));

  return { render, reset, resetEmployee };
}
