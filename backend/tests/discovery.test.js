const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const express = require("express");
const { PGlite } = require("@electric-sql/pglite");
const { registerAgents } = require("../src/agents");
const { registerReviews, inventory } = require("../src/discovery");
const { notifications } = require("../src/notifications");

test("non-domain installations need queue approval, isolate PCs and rebind only after revocation", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Department"(id int, "siteId" int);
    INSERT INTO "Department" VALUES(3,1);
    CREATE TABLE "PrinterQueue"(id text PRIMARY KEY,name text,"windowsQueue" text,"departmentId" int,"configVersion" int DEFAULT 1);
    CREATE TABLE "WindowsAgent"(id text PRIMARY KEY,"computerName" text,"queueId" text,"tokenHash" text,"lastSeen" timestamptz,"queueHealthy" boolean);
    CREATE TABLE "SystemSetting"(id int,"notificationsEnabled" boolean);
    INSERT INTO "SystemSetting" VALUES(1,true);
  `);
  await db.exec(readFileSync(require.resolve("../prisma/migrations/20261222090000_discovery/migration.sql"),"utf8"));
  await db.exec(readFileSync(require.resolve("../prisma/migrations/20261223100000_printer_removal/migration.sql"),"utf8"));
  const pool = {
    async connect() { return pool; }, release() {},
    async query(sql, args) {
      const result = await db.query(sql,args);
      return { rows: result.rows, rowCount: result.affectedRows || result.rows.length };
    },
  };
  const app = express();
  const user = { id:7, role:"admin", permissions:["printers.manage","agents.manage"] };
  app.use(express.json(), (_,res,next) => { res.locals.dashboardUser = user; next(); });
  registerAgents(app,pool);
  registerReviews(app,pool, () => (_,res,next) => next());
  const server = app.listen(0,"127.0.0.1");
  t.after(() => server.close());
  await once(server,"listening");
  async function post(url,body,key="a",status=200) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + url, {
      method:"POST", headers: { authorization:"Bearer " + key.repeat(64), "content-type":"application/json" },
      body:JSON.stringify(body)
    });
    const text = await res.text();
    assert.equal(res.status,status,text);
    return status === 200 && JSON.parse(text);
  }
  const printer = { queue:"Office", driver:"HP", port:"IP_192.168.1.11" };
  const discover = (key, printers=[printer], status=200, token=key) =>
    post("/api/agents/" + key.repeat(32) + "/discover", { computerName:key==="b"?"PC2":"PC1", version:"2", printers },token,status);
  const review = (r, action, status=200, replace=false) =>
    post("/discoveries/" + r.id,{ action, name:"Office", departmentId:3, siteId:1, replace },"a",status);
  assert.deepEqual(await discover("a"),[]);
  await discover("a",[printer],401,"b");
  await discover("a",[{ ...printer, queue:"\\\\server\\share" }],400);
  await discover("b");
  const rows = await inventory(pool);
  assert.equal(rows.length,2);
  assert.equal((await notifications(pool,user)).items.filter(i => i.target==="printer-approvals").length,2);
  const first = rows.find(r => r.host==="PC1");
  const second = rows.find(r => r.host==="PC2");
  await review(first,"approve");
  await review(first,"approve",409);
  await review(second,"reject");
  assert.deepEqual(await discover("b"),[]);
  await review(second,"restore");
  await review(second,"approve");
  const [a] = await discover("a");
  const [b] = await discover("b");
  assert.notEqual(a.queueId,b.queueId);
  const config = "/api/agents/" + a.agentId + "/configuration";
  await post(config,{computerName:"PC1"},"b",401);
  await post(config,{computerName:"PC1"});
  await review(first,"disable");
  await post(config,{computerName:"PC1"},"a",401);
  await post("/printers/" + b.queueId + "/disconnect",{});
  assert.deepEqual(await discover("b"),[]);
  await review(second,"enable");
  assert.deepEqual(await discover("b"),[b]);
  const remove = () => fetch("http://127.0.0.1:" + server.address().port + "/printers/" + b.queueId, { method:"DELETE" });
  user.role = "executive";
  assert.equal((await remove()).status,403);
  user.role = "admin";
  assert.equal((await remove()).status,200);
  assert.deepEqual(await discover("b"),[]);
  assert.equal((await remove()).status,404);
  await review(second,"restore");
  await review(second,"approve");
  assert.notEqual((await discover("b"))[0].queueId,b.queueId);
  await review(first,"enable");
  assert.equal((await discover("a",[printer,{...printer,queue:"Other"}])).length,1);
  await discover("c");
  const reinstall = (await inventory(pool)).find(r => r.installation==="c".repeat(32));
  await review(reinstall,"approve",409,true);
  await review(first,"revoke");
  await review(reinstall,"approve",409);
  await review(reinstall,"approve",200,true);
  assert.deepEqual(await discover("c"),[a]);
  assert.deepEqual(await discover("a"),[]);
  await post(config,{computerName:"PC1"},"a",401);
});
