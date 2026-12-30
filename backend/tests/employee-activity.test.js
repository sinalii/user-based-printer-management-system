const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { adminAnalytics, registerAdminAnalytics } = require("../src/admin-analytics");
const { registerDashboard } = require("../src/dashboard");

test("employee activity groups by account, reorders on new jobs and pages exact history", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const handlers = {};
  registerAdminAnalytics({
    get(path, ...args) { handlers[path] = args.at(-1); },
    post() {}, put() {},
  }, db);
  const read = (path, query = {}) => handlers[path]({ query }, { json: value => { result = value; } })
    .then(() => result);
  let result;
  await db.exec(`
    CREATE TABLE "User"(id int, "displayName" text, "printUsername" text, "workEmail" text, "departmentId" int);
    INSERT INTO "User" VALUES (1,'Alex','alex',NULL,1), (2,'Alex','alex2',NULL,1);
    CREATE TABLE "EmployeePrintRoster"(username text,email text,"departmentId" int);
    CREATE TABLE "Department"(id int,name text);
    CREATE VIEW "SiteDepartment" AS SELECT *, 'North'::text AS site, name AS "localName" FROM "Department";
    CREATE VIEW "DepartmentLookup" AS SELECT * FROM "Department";
    CREATE TABLE "PrinterQueue"(id text PRIMARY KEY,name text,"departmentId" int);
    INSERT INTO "PrinterQueue" VALUES ('q','Office',1);
    CREATE TABLE "PrintJob"("queueId" text,"jobId" text,owner text,pages int,"printedPages" int,
      "userId" int,"sourceComputerName" text,"documentName" text,"departmentId" int,
      "departmentFallback" text,decision text,reason text,status text,"createdAt" timestamptz,"submittedAt" timestamptz);
    INSERT INTO "PrintJob" ("queueId","jobId",owner,pages,"printedPages","userId",decision,"createdAt")
      SELECT 'q',n::text,'alex',2,2,1,'allow',now()-n*interval '1 minute' FROM generate_series(1,101) n;
    INSERT INTO "PrintJob" ("queueId","jobId",owner,pages,"submittedAt")
      VALUES ('q','other','alex2',7,now()-interval '10 seconds');
  `);
  // A single confirmed observation and a partial print must count exactly once.
  await db.exec(`
    INSERT INTO "PrintJob" ("queueId","jobId",owner,pages,"submittedAt")
      VALUES ('q','pending','alex2',22,now());
    UPDATE "PrintJob" SET pages=12, "printedPages"=3 WHERE "jobId"='1';
    UPDATE "PrintJob" SET "createdAt"=now() WHERE decision='allow';
    UPDATE "PrintJob" SET "printedPages"=4, "submittedAt"=now() WHERE "jobId"='other';
  `);
  const analytics = await adminAnalytics(db, { permissions: ["printjobs.view_all"] });
  assert.equal(Number(analytics.today.printed), 207);
  assert.equal(Number(analytics.today.unconfirmedJobs), 1);
  assert.equal(Number(analytics.activity.at(-1).pages), 207);
  assert.equal(Number(analytics.departmentUsage[0].pagesToday), 207);
  await db.exec(`
    DELETE FROM "PrintJob" WHERE "jobId"='pending';
    UPDATE "PrintJob" SET pages=2, "printedPages"=2, "createdAt"=now()-"jobId"::int*interval '1 minute' WHERE decision='allow';
    UPDATE "PrintJob" SET "printedPages"=NULL WHERE "jobId"='other';
  `);
  const users = await read("/employee-activity");
  assert.deepEqual(users.map(u => u.owner), ["alex2", "alex"]);
  assert.equal(Number(users[0].unconfirmed), 7);
  assert.equal(Number(users[0].unconfirmedJobs), 1);
  assert.equal(Number(users[1].printed), 202);
  const employee = users[1].employee;
  assert.equal((await read("/jobs", { employee })).hasNext, true);
  const last = await read("/jobs", { employee, offset: "100" });
  assert.deepEqual(last.jobs.map(j => j.owner), ["alex"]);
  assert.equal(last.hasNext, false);
  await db.exec(`INSERT INTO "PrintJob" ("queueId","jobId",owner,pages,"submittedAt")
    VALUES ('q','new','ALEX',3,now())`);
  const updated = await read("/employee-activity");
  assert.equal(updated.length, 2);
  assert.equal(updated[0].employee, employee);
  assert.equal(Number(updated[0].jobs), 102);
  await db.exec(`
    UPDATE "PrintJob" SET "departmentId"=1, "createdAt"=now() WHERE decision='allow';
    UPDATE "PrintJob" SET "createdAt"=now()-interval '1 day' WHERE "jobId"='1';
    UPDATE "PrintJob" SET "departmentId"=2 WHERE "jobId"='2';
  `);
  const { weeklyPrintUsage } = require("../src/print-history");
  const week = await weeklyPrintUsage(db, 1);
  assert.deepEqual(week.rows.map(row => Number(row.pages)), [0, 0, 0, 0, 0, 2, 198]);
  const otherWeek = await weeklyPrintUsage(db, 2);
  assert.equal(Number(otherWeek.rows.at(-1).pages), 2);
  const daily = await read("/jobs", { group: "employee", period: "today", departmentId: "1" });
  assert.equal(daily.jobs.length, 1);
  assert.equal(daily.jobs[0].entries.length, 99);
  assert.equal(daily.hasNext, false);
  await db.exec(`INSERT INTO "Department" VALUES (1,'Finance')`);
  const overview = { group: "overview", site: "North", departmentId: "1", status: "Printed", queueId: "q" };
  const history = await read("/jobs", overview);
  assert.equal(history.jobs.length, 8);
  assert.equal(history.hasNext, true);
  assert.equal(Number(history.jobs[0].total), 100);
  assert.equal(Number(history.jobs[0].printed), 200);
  assert.equal(history.jobs[0].localName, "Finance");
  assert.equal((await read("/jobs", { ...overview, offset: "96" })).jobs.length, 4);
  assert.equal((await read("/jobs", { ...overview, site: "South" })).jobs.length, 0);
  assert.equal((await read("/jobs", { ...overview, status: "Blocked" })).jobs.length, 0);
  await db.exec(`DELETE FROM "Department" WHERE id=1`);
  await db.exec(`UPDATE "PrintJob" SET "createdAt"="createdAt"-interval '2 days'`);
  const latest = await read("/jobs", { group: "employee", departmentId: "1" });
  assert.equal(latest.jobs.length, 1);
  assert.equal(latest.jobs[0].entries.length, 99);
  const today = await read("/jobs", { group: "employee", period: "today", departmentId: "1" });
  assert.equal(today.jobs.length, 0);

  await db.exec('UPDATE "PrintJob" SET "departmentId" = 1 WHERE decision = \'allow\'');
  const dashboardHandlers = {};
  const app = {
    use() {},
    get(path, handler) { dashboardHandlers[path] = handler; },
    post() {}, put() {}, patch() {}, delete() {},
  };
  registerDashboard(app, db);
  const contributionJobs = dashboardHandlers["/api/dashboard/contributions/jobs"];
  const manager = { role: "manager", id: 99, departmentId: 1, permissions: ["reports.view_department"] };
  const readContributionJobs = async (query, user = manager) => {
    let response;
    let status;
    await contributionJobs({ query }, {
      locals: { dashboardUser: user },
      json(value) { response = value; },
      sendStatus(code) { status = code; },
    });
    return status ?? response;
  };
  const contribution = { employeeKey: "user:1", departmentId: "1", department: "", offset: "0" };
  const firstContributionPage = await readContributionJobs(contribution);
  assert.equal(firstContributionPage.jobs.length, 50);
  assert.equal(firstContributionPage.hasNext, true);
  assert.ok(firstContributionPage.jobs.every(job => job.userId === 1));
  const lastContributionPage = await readContributionJobs({ ...contribution, offset: "100" });
  assert.equal(lastContributionPage.jobs.length, 1);
  assert.equal(lastContributionPage.hasNext, false);
  assert.equal(await readContributionJobs(contribution, { ...manager, permissions: [] }), 403);

  await db.exec(`
    CREATE TABLE "QuotaRequest"(status text);
    INSERT INTO "QuotaRequest" VALUES ('pending'), ('approved');
    INSERT INTO "PrintJob" ("queueId","jobId",owner,decision,reason,"createdAt") VALUES
      ('q','limit','alex','block','quota_exceeded',now()),
      ('q','missing','alex','block','quota_not_configured',now()),
      ('q','other-block','alex','block','policy',now()),
      ('q','yesterday','alex','block','quota_exceeded',now()-interval '1 day');
  `);
  const insights = await adminAnalytics(db, { permissions: ["printjobs.view_all", "quotas.approve"] });
  assert.equal(insights.today.blocked, 3);
  assert.equal(insights.today.quotaExceptions, 2);
  assert.equal(insights.approvals.find(row => row.status === "pending").count, 1);

  // Only explicit blocks in the manager's department count, even with pending jobs.
  await db.exec(`
    ALTER TABLE "PrinterQueue" ADD COLUMN "deletedAt" timestamptz;
    CREATE TABLE "WindowsAgent" ("queueId" text, "tokenHash" text, "lastSeen" timestamptz, "queueHealthy" boolean);
    INSERT INTO "PrintJob" ("queueId","jobId",owner,"departmentId",decision,"createdAt","submittedAt") VALUES
      ('q','denied','alex',1,'block',now(),now()),
      ('q','review','alex',1,'hold',now(),now()),
      ('q','waiting','alex',1,'allow',now(),now()),
      ('q','elsewhere','alex',2,'block',now(),now());
  `);
  registerDashboard(app, {
    query: (sql, params) => sql.startsWith("WITH calendar AS") ? { rows: [] } : db.query(sql, params),
  });
  await dashboardHandlers["/api/dashboard"]({}, {
    locals: { dashboardUser: { ...manager, permissions: ["reports.view_department", "printers.view"] } },
    json: data => { result = data; },
  });
  assert.equal(Number(result.totals.blockedJobs), 1);
  assert.equal(Number(result.printers[0].blockedJobs), 1);
  assert.equal(result.contributions.reduce((sum, row) => sum + Number(row.blockedJobs), 0), 1);

  await db.exec(`
    INSERT INTO "Department" VALUES (1,'IT');
    ALTER TABLE "PrintJob" ADD COLUMN "quotaIds" int[];
    ALTER TABLE "QuotaRequest" ADD COLUMN "quotaId" int, ADD COLUMN pages int;
    CREATE TABLE "DepartmentQuotaUsage" (id int, "departmentId" int, "periodType" text, period text,
      "startDate" date, "endDate" date, allocated int, "recurringAllowance" int,
      "allocationChangedAt" timestamptz, used bigint, reserved bigint);
    INSERT INTO "DepartmentQuotaUsage" VALUES
      (7,1,'monthly','current',current_date-2,current_date+2,600,600,now(),75,5),
      (8,2,'monthly','current',current_date-2,current_date+2,800,800,now(),25,0);
    INSERT INTO "PrintJob" ("queueId","jobId",owner,"userId","departmentId",decision,"createdAt","printedPages","quotaIds","documentName") VALUES
      ('q','mine','tom',77,1,'allow',now(),15,'{7}','My file'),
      ('q','coworker','jen',78,1,'allow',now(),60,'{7}','Private file'),
      ('q','mine-blocked','tom',77,1,'block',now(),NULL,'{}','Rejected');
  `);
  const employeeUser = { id: 77, role: "employee", homeDepartmentId: 1, permissions: [
    "printjobs.view_own", "quotas.view", "reports.view_department", "printjobs.view_all",
  ] };
  const response = { locals: { dashboardUser: employeeUser }, json: data => { result = data; } };
  await dashboardHandlers["/api/dashboard"]({}, response);
  assert.equal(result.personalTotals.jobs, 2);
  assert.equal(result.personalTotals.printed, 1);
  assert.equal(result.personalTotals.blocked, 1);
  assert.equal(Number(result.personalTotals.printedPages), 15);
  assert.deepEqual(result.quotas.map(q => [Number(q.personalPages), q.used]), [[15, 75]]);
  assert.equal(result.contributions, undefined);
  assert.equal(result.jobs, undefined);
  assert.equal(await readContributionJobs(contribution, employeeUser), 403);
  await dashboardHandlers["/api/dashboard/jobs/mine"]({ query: {} }, response);
  assert.deepEqual(result.jobs.map(j => j.jobId).sort(), ["mine", "mine-blocked"]);
});

test("active queue follows live, stale, completed and departed jobs", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  let handler;
  registerAdminAnalytics({
    get(path, ...args) { if (path === "/active-queue") handler = args.at(-1); },
    post() {}, put() {},
  }, db);
  await db.exec(`
    CREATE TABLE "PrinterQueue"(id text, name text);
    CREATE TABLE "WindowsAgent"(id text, "queueId" text, "queueHealthy" boolean, "lastSeen" timestamptz);
    CREATE TABLE "PrintJob"("agentId" text, "queueId" text, "jobId" text, "windowsJobId" int,
      "submittedAt" timestamptz, owner text, "sourceComputerName" text, "documentName" text,
      pages int, status text, present boolean, "printedPages" int);
    INSERT INTO "PrinterQueue" VALUES ('q','Office');
    INSERT INTO "WindowsAgent" VALUES ('a','q',true,now());
    INSERT INTO "PrintJob" VALUES ('a','q','one',1,now(),'user','PC','Doc',3,'Spooling',true,NULL);
  `);
  async function states() {
    let result;
    await handler({}, { locals: { dashboardUser: { role: "admin" } }, json(rows) { result = rows; } });
    return result.map(row => row.state);
  }
  assert.deepEqual(await states(), ["waiting"]);
  await db.exec(`UPDATE "PrintJob" SET status='Printing'`);
  assert.deepEqual(await states(), ["printing"]);
  await db.exec(`UPDATE "WindowsAgent" SET "lastSeen"=now()-interval '2 minutes'`);
  assert.deepEqual(await states(), ["unverified"]);
  await db.exec(`UPDATE "PrintJob" SET present=false`);
  assert.deepEqual(await states(), []);
  await db.exec(`UPDATE "PrintJob" SET present=true, "printedPages"=3`);
  assert.deepEqual(await states(), []);
});

test("active queue prioritizes terminal and attention flags over printing", () => {
  const { activeQueueStatus } = require("../src/admin-analytics");
  for (const status of ["Printed, Retained", "Complete", "Deleted", "Retained", "Cancelled", "Deleting, Printing"]) {
    assert.equal(activeQueueStatus(status), null);
  }
  assert.equal(activeQueueStatus("Printing, Retained"), "printing");
  assert.equal(activeQueueStatus("Spooling"), "waiting");
  assert.equal(activeQueueStatus("Normal"), "waiting");
  assert.equal(activeQueueStatus("Paused, Printing"), "paused");
  assert.equal(activeQueueStatus("PaperOut, Printing"), "error");
  assert.equal(activeQueueStatus("Blocked"), "stuck");
});
