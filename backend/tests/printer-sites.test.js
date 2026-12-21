const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { PGlite } = require("@electric-sql/pglite");
const { registerAdmin } = require("../src/admin");

test("printer creation and moves validate the site even for identical department names", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Department"(id int PRIMARY KEY, "siteId" int, name text);
    INSERT INTO "Department" VALUES (10,1,'IT'), (20,5,'IT');
    CREATE TABLE "PrinterQueue"(id text PRIMARY KEY, name text, "departmentId" int, "windowsQueue" text);
    CREATE TABLE "WindowsAgent"(id text PRIMARY KEY, "computerName" text, "queueId" text, "tokenHash" text);
  `);
  const pool = {
    connect: async () => pool, release() {},
    async query(sql, args) {
      const result = await db.query(sql, args);
      return { ...result, rowCount: result.rows.length || result.affectedRows };
    },
  };
  const app = express();
  app.use(express.json(), (req, res, next) => {
    res.locals.dashboardUser = { permissions: ["printers.manage", "agents.manage"] };
    next();
  });
  registerAdmin(app, pool);
  const server = app.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  t.after(() => server.close());
  const send = async (path, body, method = "POST") => {
    const url = "http://127.0.0.1:" + server.address().port + "/api/dashboard/admin/printers" + path;
    const response = await fetch(url, { method, headers: {"Content-Type":"application/json"}, body: JSON.stringify(body) });
    return response.status;
  };
  const printer = { id:"a", name:"Office", siteId:1, departmentId:10, windowsQueue:"Office" };
  assert.equal(await send("", {...printer, siteId:5}), 409);
  assert.equal(await send("", printer), 201);
  const second = { ...printer, siteId:5, computerName:"PC2", agentId:"agent2" };
  assert.equal(await send("/registration", second), 404);
  assert.equal(await send("/registration", {...second, departmentId:20}), 201);
  assert.equal(await send("/a/department", {siteId:1, departmentId:20}, "PUT"), 404);
  const assignments = async () => (await db.query('SELECT "departmentId" FROM "PrinterQueue" ORDER BY 1')).rows;
  assert.deepEqual(await assignments(), [{departmentId:10}, {departmentId:20}]);
  assert.equal(await send("/a/department", {siteId:5, departmentId:20}, "PUT"), 204);
  assert.deepEqual(await assignments(), [{departmentId:20}, {departmentId:20}]);
});
