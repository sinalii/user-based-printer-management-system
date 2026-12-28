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
