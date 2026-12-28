function createAccess() {
  let passwordChangeRequired = false;

  const signup = $("signup");
  const { siteId, departmentId } = signup.elements;
  let departments = [], loading;

  function filterDepartments() {
    const selected = Number(siteId.value);
    departmentId.disabled = !selected;
    departmentId.replaceChildren(new Option(selected ? "Select department" : "Select site first", ""),
      ...departments.filter(row => row.id != null && row.siteId === selected)
        .map(row => new Option(row.localName, row.id)));
  }
  siteId.addEventListener("change", filterDepartments);

  async function loadLocations() {
    if (loading || departments.length) return;
    loading = true;
    try {
      departments = await request("/api/auth/signup/departments");
      const sites = new Map(departments.map(row => [row.siteId, row.site]));
      const available = new Set(departments.filter(row => row.id != null).map(row => row.siteId));
      siteId.replaceChildren(new Option("Select site", ""), ...Array.from(sites, ([id, name]) => {
        const option = new Option(available.has(id) ? name : name + " (no departments)", id);
        option.disabled = !available.has(id);
        return option;
      }));
      filterDepartments();
    } catch {
      if (!signup.hidden) text("auth-status", "Could not load sites. Reopen signup to try again.");
    } finally {
      loading = false;
    }
  }

  function render(hash) {
    const mode = passwordChangeRequired ? "change" : ["signup", "employee"].includes(hash) ? "signup" : "login";
    $("login").hidden = mode !== "login";
    signup.hidden = mode !== "signup";
    $("change-password").hidden = mode !== "change";
    $("login-link").hidden = mode !== "signup";
    $("signup-prompt").hidden = mode !== "login";
    text("auth-title", { login: "Sign in", signup: "Sign up", change: "Change your temporary password" }[mode]);
    text("auth-description", {
      login: "Sign in with your work email and password.",
      signup: "Choose your account type, site and department. An administrator will review your request.",
      change: "Choose a new password before opening your workspace.",
    }[mode]);
    if (mode === "signup") loadLocations();
    else {
      signup.reset();
      if (departments.length) filterDepartments();
    }
  }

  function reset(requirePasswordChange = false) {
    passwordChangeRequired = requirePasswordChange;
  }

  submit("login", "auth-status", async ({ username, password }, form) => {
    await request("/api/auth/login", { method: "POST", body: { username, password } });
    form.reset();
    await load();
  });

  submit("signup", "auth-status", async ({ email, password, confirmation, role, siteId, departmentId }) => {
    if (password !== confirmation) throw new Error("Passwords must match.");
    await request("/api/auth/signup", { method: "POST", body: {
      email, password, confirmation, role, siteId: Number(siteId), departmentId: Number(departmentId),
    } });
    history.replaceState(null, "", "#login");
    route();
    text("auth-status", role === "employee" ? "If your work email is eligible, your signup is awaiting administrator approval." :
      "Sign in with the password you chose to find your request reference for the administrator.");
    $("login").elements.username.value = email.trim();
  });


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

  return { render, reset };
}
