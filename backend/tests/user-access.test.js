const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");
const { PGlite } = require("@electric-sql/pglite");
const { registerUserAdmin } = require("../src/user-admin");
const { registerDashboardAuth } = require("../src/dashboard-auth");
const { registerDashboard } = require("../src/dashboard");

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Role"(id int PRIMARY KEY, name text);
    CREATE TABLE "AdminAudit"(action text, subject text);
    INSERT INTO "Role" VALUES (2,'Department Manager');
    INSERT INTO "Role" VALUES (3,'Employee');
    CREATE TABLE "Permission"(id int, permission text, admin boolean, manager boolean, employee boolean);
    INSERT INTO "Permission" VALUES (1,'users.view',true,false,false);
    CREATE TABLE "EmployeePrintRoster"(username text, email text, "departmentId" int);
    INSERT INTO "EmployeePrintRoster" VALUES ('alex','alex@example.test',1), ('sam','sam@example.test',1);
    CREATE TABLE "Department"(id int PRIMARY KEY);
    INSERT INTO "Department" VALUES (1);
    CREATE TABLE "User"(id serial PRIMARY KEY, "printUsername" text, "workEmail" text UNIQUE,
      "managerRequestedAt" timestamptz,
      "accountEnabled" boolean DEFAULT true, "roleId" int, "passwordHash" text, "mustChangePassword" boolean,
      "departmentId" int, "requestedDepartmentId" int, "displayName" text, "requestedSignupRole" text);
    CREATE TABLE "DashboardSession"("tokenHash" text, "userId" int, "expiresAt" timestamptz);
  `);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218070000_user_signup_state/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261228130000_signup_departments/migration.sql"), "utf8"));
  await db.exec(`
    ALTER TABLE "EmployeePrintRoster" ADD department text DEFAULT 'IT';
    INSERT INTO "Department" VALUES (2);
    CREATE TABLE "Site"(id int, name text);
    INSERT INTO "Site" VALUES (1,'Site1'),(2,'Site2'),(3,'Site3');
    CREATE VIEW "SiteDepartment" AS SELECT id, id AS "siteId", 'Site' || id AS site,
      'IT' AS "localName", 'Site' || id || '.IT' AS name FROM "Department";
  `);
  await db.exec('CREATE TABLE "SystemSetting"(id int, "notificationsEnabled" boolean); INSERT INTO "SystemSetting" VALUES (1,true)');
  const pool = {
    connect: async () => pool, release() {},
    async query(sql, params) {
      const result = await db.query(sql, params);
      return { rows: result.rows, rowCount: result.rows.length || result.affectedRows };
    },
  };
  const app = express();
  app.use(express.json());
  registerDashboardAuth(app, pool);
  registerDashboard(app, pool);
  require("../src/admin").registerAdmin(app, pool);
  const router = express.Router();
  const actor = { id: 99, username: "primary", role: "admin" };
  router.use((req, res, next) => {
    res.locals.dashboardUser = { ...actor,
      permissions: ["users.create", "users.update", "roles.assign", "users.deactivate", "permissions.manage"] };
    next();
  });
  registerUserAdmin(router, pool);
  app.use("/test", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const send = (path, body, method = "POST", cookie = "") => fetch(
    "http://127.0.0.1:" + server.address().port + path, {
      headers: { "content-type": "application/json", cookie, connection: "close" },
      method, body: JSON.stringify(body),
    });
  return { db, send, actor };
}

test("admin login loads the summary without a policy table even with legacy grants", async t => {
  const { db, send } = await setup(t);
  await db.exec(`
    INSERT INTO "Role" VALUES (1,'Administrator');
    INSERT INTO "Permission" VALUES (2,'policies.view',true,false,false);
    ALTER TABLE "SystemSetting" ADD "directorySyncEnabled" boolean,
      ADD "directorySyncIntervalMinutes" int, ADD "operationalNote" text;
  `);
  const password = "test-admin-only";
  await db.query('INSERT INTO "User" ("printUsername","roleId","passwordHash") VALUES ($1,1,$2)',
    ["admin", await require("../src/dashboard-auth").passwordHash(password)]);
  const login = await send("/api/auth/login", { username: "admin", password });
  assert.equal(login.status, 204);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const summary = await send("/api/dashboard/admin", undefined, "GET", cookie);
  assert.equal(summary.status, 200);
  assert.ok((await summary.json()).analytics);
});

test("employee signup needs admin approval and keeps the chosen password", async t => {
  const { db, send } = await setup(t);
  const token = "a".repeat(64);
  const hash = require("node:crypto").createHash("sha256").update(token).digest("hex");
  await db.exec(`
    INSERT INTO "Role" VALUES (1,'Administrator');
    INSERT INTO "Permission" VALUES (2,'managers.review',true,true,false);
    INSERT INTO "User" (id,"printUsername","roleId","passwordHash") VALUES (99,'admin',1,'test');
    INSERT INTO "DashboardSession" VALUES ('${hash}',99,now()+interval '1 hour');
  `);
  const body = { email:"alex@example.test", password:"Chosen-pass", confirmation:"Chosen-pass", role:"employee", siteId:2, departmentId:2 };
  const locations = await (await send("/api/auth/signup/departments", undefined, "GET")).json();
  assert.deepEqual(locations.map(d => [d.siteId, d.id]), [[1,1],[2,2],[3,null]]);
  const signup = changes => send("/api/auth/signup", { ...body, ...changes });
  const login = () => send("/api/auth/login", { username:body.email, password:body.password });
  const review = (path, method, data) => send("/api/dashboard/account-requests" + path, data, method, "print_dashboard=" + token);
  assert.equal((await signup({confirmation:"wrong"})).status,400);
  assert.equal((await signup({departmentId:1})).status,400);
  assert.equal((await signup()).status,202);
  assert.equal((await login()).status,403);
  const alerts = async () => (await require("../src/notifications").notifications(db,
    { role: "admin", permissions: ["managers.review"] })).items;
  assert.equal((await alerts())[0].target, "manager-approvals");
  assert.equal((await alerts())[0].title, "Account approvals");
  const [pending] = await (await review("", "GET")).json();
  assert.equal(pending.role,"employee");
  assert.equal(pending.department,"Site2.IT");
  const path = "/" + pending.id;
  const approve = () => review(path,"PUT",{identityConfirmed:true});
  await db.exec('UPDATE "User" SET "roleId"=2 WHERE id=99');
  assert.equal((await approve()).status,409);
  assert.equal((await review(path,"DELETE")).status,409);
  await db.exec('UPDATE "User" SET "roleId"=1 WHERE id=99');
  assert.equal((await review(path,"DELETE")).status,204);
  assert.deepEqual(await alerts(), []);
  assert.equal((await login()).status,401);
  assert.equal((await signup()).status,202);
  assert.equal((await approve()).status,204);
  assert.deepEqual(await alerts(), []);
  assert.equal((await approve()).status,409);
  assert.equal((await login()).status,204);
  assert.equal((await db.query('SELECT "roleId" FROM "User" WHERE id=$1',[pending.id])).rows[0].roleId,3);
  assert.equal((await send("/api/auth/employee/code",{})).status,404);
  assert.equal((await send("/api/auth/employee/password",{})).status,404);
});

test("new manager signups have timestamps and require approval", async t => {
  const { db, send } = await setup(t);
  await db.exec(`INSERT INTO "EmployeePrintRoster" VALUES ('casey','casey@example.test',1)`);
  const signup = { email:"casey@example.test", password:"Test-pass-only", role:"manager", siteId:1, departmentId:1 };
  assert.equal((await send("/api/auth/signup", signup)).status,202);
  const pending = await db.query(`SELECT "isSignupPending", "createdAt" IS NOT NULL AS created,
    "accessRequestedAt" IS NOT NULL AS requested FROM "User" WHERE "workEmail"='casey@example.test'`);
  assert.deepEqual(pending.rows,[{isSignupPending:true,created:true,requested:true}]);
  const denied = await send("/api/auth/login",{username:signup.email,password:signup.password});
  assert.equal(denied.status,403);
  assert.match((await denied.json()).error,/request reference/);
  const feed = await require("../src/notifications").notifications(db,
    { role: "admin", permissions: ["managers.review"] });
  assert.equal(feed.items[0].title, "Account approvals");
});

test("role permissions and rejection of removed role IDs", async t => {
  const { db, send } = await setup(t);
  const grant = { previousPermissions: [], permissions: ["users.view"] };
  assert.equal((await send("/test/roles/1/permissions", grant, "PUT")).status, 400);
  assert.equal((await send("/test/roles/2/permissions", grant, "PUT")).status, 204);
  assert.equal((await send("/test/roles/2/permissions", grant, "PUT")).status, 409);
  const matrix = await (await send("/test/roles", undefined, "GET")).json();
  assert.deepEqual(matrix.roles.find(role => role.id === 2).permissions, ["users.view"]);
  assert.deepEqual((await db.query('SELECT admin,manager,employee FROM "Permission"')).rows,
    [{admin:true,manager:true,employee:false}]);
  assert.equal((await send("/test/users", { roleId: 4, accountEnabled: true, rosterUsername: "alex" })).status, 400);
});

test("admin promotion and demotion rotate credentials, revoke sessions and audit both changes", async t => {
  const { db, send, actor } = await setup(t);
  const password = "Existing-test-pass";
  const hash = await require("../src/dashboard-auth").passwordHash(password);
  await db.exec(`INSERT INTO "Role" VALUES (1,'Administrator');
    INSERT INTO "User" ("printUsername","roleId","passwordHash","mustChangePassword")
    VALUES ('primary',1,'disabled',false)`);
  assert.equal((await send("/test/users", { rosterUsername: "alex", roleId: 3, accountEnabled: true })).status, 201);
  const update = (data, id = 2) => send("/test/users/" + id, { accountEnabled: true, ...data }, "PUT");
  const grant = { roleId: 1, adminChange: "grant" };
  const revoke = { roleId: 3, adminChange: "revoke" };
  assert.equal((await update(grant)).status, 409);
  assert.equal((await update(revoke, 1)).status, 409);
  assert.equal((await update(revoke, 99)).status, 400);
  assert.equal((await send("/test/users", { ...grant, rosterUsername: "sam", accountEnabled: true })).status, 403);
  await db.query('UPDATE "User" SET "passwordHash"=$1, "departmentId"=1 WHERE id=2', [hash]);
  const login = () => send("/api/auth/login", { username: "alex@example.test", password });
  assert.equal((await login()).status, 204);
  actor.role = "manager";
  assert.equal((await update(grant)).status, 400);
  actor.role = "admin";
  assert.equal((await update({ roleId: 1 })).status, 409);
  const promotion = await update(grant);
  assert.equal(promotion.status, 200);
  const promoted = await promotion.json();
  assert.equal(promoted.temporaryPassword.length, 8);
  const user = (await db.query('SELECT * FROM "User" WHERE id=2')).rows[0];
  assert.equal(user.roleId, 1);
  assert.equal(user.departmentId, null);
  assert.notEqual(user.passwordHash, hash);
  assert.equal(user.mustChangePassword, true);
  assert.equal((await db.query('SELECT * FROM "DashboardSession"')).rows.length, 0);
  assert.equal((await login()).status, 401);
  const signIn = pw => send("/api/auth/login", { username: "alex@example.test", password: pw });
  assert.equal((await (await signIn(promoted.temporaryPassword)).json()).mustChangePassword, true);
  actor.role = "manager";
  assert.equal((await update(revoke)).status, 403);
  actor.role = "admin";
  const demotion = await update(revoke);
  assert.equal(demotion.status, 200);
  const demoted = await demotion.json();
  assert.equal(demoted.employeeSignup, false);
  assert.equal(demoted.temporaryPassword.length, 8);
  assert.equal((await db.query('SELECT * FROM "DashboardSession"')).rows.length, 0);
  assert.equal((await signIn(promoted.temporaryPassword)).status, 401);
  assert.equal((await (await signIn(demoted.temporaryPassword)).json()).mustChangePassword, true);
  const audit = (await db.query('SELECT * FROM "AdminAudit" ORDER BY action')).rows;
  assert.deepEqual(audit.map(row => row.action), ["Administrator access granted", "Administrator access revoked",
    "Temporary password issued", "Temporary password issued"]);
  assert.ok(audit.every(row => row.subject.includes("alex@example.test") && row.subject.includes("primary")));
});

test("disabled manager can become an employee and complete first sign-in after activation", async t => {
  const { send, actor } = await setup(t);
  const created = await send("/test/users", { rosterUsername: "alex", roleId: 2, departmentId: 1, accountEnabled: true });
  const manager = await created.json();
  assert.equal(manager.temporaryPassword.length, 8);
  const path = "/test/users/" + manager.id;
  const login = password => send("/api/auth/login", { username: manager.email, password });
  assert.equal((await send(path + "/deactivate", {}, "PATCH")).status, 204);
  const changed = await send(path, { roleId: 3, accountEnabled: false }, "PUT");
  assert.equal(changed.status, 200);
  const employee = await changed.json();
  assert.equal(employee.temporaryPassword.length, 8);
  assert.equal(employee.accountEnabled, false);
  assert.equal((await login(employee.temporaryPassword)).status, 403);
  assert.equal((await send(path + "/activate", {}, "PATCH")).status, 204);
  assert.equal((await login(manager.temporaryPassword)).status, 401);
  assert.equal((await send(path, { roleId: 3, accountEnabled: true }, "PUT")).status, 204);
  const first = await login(employee.temporaryPassword);
  assert.equal((await first.json()).mustChangePassword, true);
  const password = "Employee-test-pass";
  assert.equal((await send("/api/auth/change-password", { currentPassword: employee.temporaryPassword, password },
    "POST", first.headers.get("set-cookie").split(";")[0])).status, 204);
  assert.equal((await login(password)).status, 204);
  actor.role = "manager";
  assert.equal((await send(path + "/temporary-password", {})).status, 403);
  actor.role = "admin";
  const reset = await (await send(path + "/temporary-password", {})).json();
  assert.equal(reset.temporaryPassword.length, 8);
  assert.equal((await (await login(reset.temporaryPassword)).json()).mustChangePassword, true);
});
