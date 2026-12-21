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
    INSERT INTO "Role" VALUES (3,'Employee'), (4,'Renamed executive');
    CREATE TABLE "Permission"(id int, permission text, admin boolean, manager boolean, employee boolean, executive boolean);
    INSERT INTO "Permission" VALUES (1,'users.view',true,false,false,false);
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

test("new manager signups have timestamps and require approval", async t => {
  const { db, send } = await setup(t);
  await db.exec(`INSERT INTO "EmployeePrintRoster" VALUES ('casey','casey@example.test',1)`);
  const signup = { email:"casey@example.test", password:"Test-pass-only", role:"manager", departmentId:1 };
  assert.equal((await send("/api/auth/signup", signup)).status,202);
  const pending = await db.query(`SELECT "isSignupPending", "createdAt" IS NOT NULL AS created,
    "accessRequestedAt" IS NOT NULL AS requested FROM "User" WHERE "workEmail"='casey@example.test'`);
  assert.deepEqual(pending.rows,[{isSignupPending:true,created:true,requested:true}]);
  const denied = await send("/api/auth/login",{username:signup.email,password:signup.password});
  assert.equal(denied.status,403);
  assert.match((await denied.json()).error,/request reference/);
});

test("executive sign-in, reactivation and promotion", async t => {
  const { db, send } = await setup(t);
  const grant = { previousPermissions: [], permissions: ["users.view"] };
  assert.equal((await send("/test/roles/1/permissions", grant, "PUT")).status, 400);
  assert.equal((await send("/test/roles/2/permissions", grant, "PUT")).status, 204);
  assert.equal((await send("/test/roles/2/permissions", grant, "PUT")).status, 409);
  const matrix = await (await send("/test/roles", undefined, "GET")).json();
  assert.deepEqual(matrix.roles.find(role => role.id === 2).permissions, ["users.view"]);
  assert.deepEqual((await db.query('SELECT admin,manager,employee,executive FROM "Permission"')).rows,
    [{admin:true,manager:true,employee:false,executive:false}]);
  const executive = { roleId: 4, accountEnabled: true };
  const create = temporaryPassword => send("/test/users", { ...executive, rosterUsername: "alex", temporaryPassword });
  assert.equal((await create("short")).status, 400);
  const initial = "Test-only-pass";
  const account = await create(initial);
  assert.equal(account.status, 201);
  const login = (password, username = "alex@example.test") => send("/api/auth/login", { username, password });
  const first = await login(initial);
  assert.equal((await first.json()).mustChangePassword, true);
  const cookie = first.headers.get("set-cookie").split(";")[0];
  const locked = await send("/api/dashboard", undefined, "GET", cookie);
  assert.equal((await locked.json()).code, "PASSWORD_CHANGE_REQUIRED");
  const password = "My-new-test-pass";
  assert.equal((await send("/api/auth/change-password", { currentPassword: initial, password }, "POST", cookie)).status, 204);
  assert.equal((await login(initial)).status, 401);
  assert.equal((await send("/test/users/1", executive, "PUT")).status, 204);
  assert.equal((await login(password)).status, 204);
  assert.equal((await send("/test/users/1/deactivate", {}, "PATCH")).status, 204);
  assert.equal((await login(password)).status, 403);
  assert.equal((await send("/test/users/1/activate", {}, "PATCH")).status, 204);
  assert.equal((await login(password)).status, 204);
  assert.equal((await send("/test/users", { rosterUsername: "sam", role: "employee", accountEnabled: true })).status, 201);
  const promotion = await send("/test/users/2", executive, "PUT");
  assert.equal(promotion.status, 200);
  const credentials = await promotion.json();
  assert.equal(credentials.email, "sam@example.test");
  assert.ok(credentials.temporaryPassword.length >= 8);
  assert.equal((await (await login(credentials.temporaryPassword, credentials.email)).json()).mustChangePassword, true);
  await db.exec(`UPDATE "User" SET "roleId" = 2, "mustChangePassword" = false WHERE id = 2`);
  const chosen = "Manager-promotion-test";
  const promoted = await send("/test/users/2", { ...executive, temporaryPassword: chosen }, "PUT");
  assert.equal(promoted.status, 200);
  assert.equal((await promoted.json()).temporaryPassword, chosen);
  assert.equal((await (await login(chosen, credentials.email)).json()).mustChangePassword, true);
  const reset = await send("/test/users/1/temporary-password", {});
  assert.equal(reset.status, 200);
  const replacement = await reset.json();
  assert.equal(replacement.id, 1);
  assert.equal((await login(password)).status, 401);
  assert.equal((await (await login(replacement.temporaryPassword)).json()).mustChangePassword, true);
  const edit = temporaryPassword => send("/test/users/1/temporary-password", { temporaryPassword });
  assert.equal((await edit("short")).status, 400);
  assert.equal((await edit("Edited-temp-pass")).status, 200);
  assert.equal((await login(replacement.temporaryPassword)).status, 401);
  assert.equal((await (await login("Edited-temp-pass")).json()).mustChangePassword, true);
});

test("admin promotion preserves the employee login, revokes sessions and audits both changes", async t => {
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
  assert.equal((await update(grant)).status, 204);
  const user = (await db.query('SELECT * FROM "User" WHERE id=2')).rows[0];
  assert.equal(user.roleId, 1);
  assert.equal(user.departmentId, null);
  assert.equal(user.passwordHash, hash);
  assert.equal((await db.query('SELECT * FROM "DashboardSession"')).rows.length, 0);
  assert.equal((await login()).status, 204);
  actor.role = "manager";
  assert.equal((await update(revoke)).status, 403);
  actor.role = "admin";
  assert.equal((await update(revoke)).status, 204);
  assert.equal((await db.query('SELECT * FROM "DashboardSession"')).rows.length, 0);
  const audit = (await db.query('SELECT * FROM "AdminAudit" ORDER BY action')).rows;
  assert.deepEqual(audit.map(row => row.action), ["Administrator access granted", "Administrator access revoked"]);
  assert.ok(audit.every(row => row.subject.includes("alex@example.test") && row.subject.includes("primary")));
});
