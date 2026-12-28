const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { notifications } = require("../src/notifications");

test("notifications enforce role, grants, department, requester and system settings", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "QuotaCharge" ("departmentId" int, period text, pages int, state text);
    INSERT INTO "QuotaCharge" VALUES (1,'A',20,'reserved'), (1,'A',60,'printed'), (2,'B',10,'printed'), (1,'C',100,'printed');
    CREATE TABLE "SystemSetting"(id int, "notificationsEnabled" boolean);
    INSERT INTO "SystemSetting" VALUES (1,true);
    CREATE TABLE "Department"(id int, name text);
    CREATE VIEW "SiteDepartment" AS SELECT * FROM "Department";
    INSERT INTO "Department" VALUES (1,'Sales'), (2,'Finance');
    CREATE TABLE "DepartmentQuota"("departmentId" int, period text, used int, allocated int,
      "startDate" date, "endDate" date, "allocationChangedAt" timestamptz);
    INSERT INTO "DepartmentQuota" VALUES
      (1,'A',60,100,current_date-1,current_date+1,null),
      (2,'B',10,100,current_date-1,current_date+1,now()),
      (1,'C',100,100,current_date-5,current_date-3,now());
    CREATE TABLE "QuotaRequest"(id int, "departmentId" int, "requesterId" int, status text,
      period text, pages int, "decidedAt" timestamptz);
    INSERT INTO "QuotaRequest" VALUES
      (1,1,7,'approved','A',10,now()), (2,1,8,'rejected','A',15,now()),
      (3,2,7,'approved','B',20,now()), (4,1,7,'pending','A',5,null),
      (5,1,7,'rejected','A',20,now()-interval '31 days');
    CREATE TABLE "PrinterQueue"(id int, name text, "deletedAt" timestamptz);
    CREATE TABLE "WindowsAgent"(id text,"queueId" int,"lastSeen" timestamptz,"queueHealthy" boolean);
    INSERT INTO "PrinterQueue" VALUES (1,'Offline'), (2,'Healthy');
    INSERT INTO "WindowsAgent" VALUES ('a',2,now(),true);
    CREATE TABLE "PrintJob"(decision text,"createdAt" timestamptz);
    INSERT INTO "PrintJob" VALUES ('block',now());
    ALTER TABLE "DepartmentQuota" ADD COLUMN "monthlyAllowance" int;
    ALTER TABLE "PrinterQueue" ADD COLUMN "departmentId" int DEFAULT 1;
    ALTER TABLE "WindowsAgent" ADD COLUMN "computerName" text DEFAULT 'pc';
    ALTER TABLE "PrintJob" ADD COLUMN "queueId" int, ADD COLUMN "jobId" text,
      ADD COLUMN owner text, ADD COLUMN pages int,
      ADD COLUMN "userId" int, ADD COLUMN "sourceComputerName" text, ADD COLUMN "documentName" text,
      ADD COLUMN "assignmentRequired" boolean, ADD COLUMN "departmentId" int,
      ADD COLUMN "departmentFallback" text, ADD COLUMN reason text;
    CREATE TABLE "User"(id int, "displayName" text, "printUsername" text, "workEmail" text, "departmentId" int);
    CREATE TABLE "EmployeePrintRoster"(username text, email text, "departmentId" int);
    CREATE TABLE "SpoolerJob"("agentId" text, "windowsJobId" bigint, "submittedAt" timestamptz,
      pages int, owner text, "sourceComputerName" text, "documentName" text);
    INSERT INTO "SpoolerJob" VALUES ('a',1,now(),20), ('a',2,now()-interval '10 days',50), ('a',3,now(),30);
    INSERT INTO "PrintJob" ("queueId","jobId",decision,pages)
      SELECT 2,'pc-3-' || (621355968000000000 + (extract(epoch FROM "submittedAt") * 10000000)::bigint),
      'allow',30 FROM "SpoolerJob" WHERE "windowsJobId" = 3;
    CREATE TABLE "DirectorySyncRun"(id int, status text,"finishedAt" timestamptz);
    INSERT INTO "DirectorySyncRun" VALUES (1,'failed',now());
  `);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217150000_derive_quota_usage/migration.sql"), "utf8"));
  await db.exec(`ALTER TABLE "QuotaRequest" ADD COLUMN "createdAt" timestamptz;
    UPDATE "DepartmentQuota" SET period=to_char("startDate",'YYYY-MM-DD');
    UPDATE "QuotaCharge" SET period=to_char(current_date - CASE WHEN period='C' THEN 5 ELSE 1 END,'YYYY-MM-DD');
    UPDATE "QuotaRequest" SET period=to_char(current_date-1,'YYYY-MM-DD');`);
  await db.exec(`ALTER TABLE "QuotaCharge" ADD COLUMN "queueId" text DEFAULT 'queue',
    ADD COLUMN "jobId" serial;`);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217160000_quota_period_type/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217170000_recurring_allowance/migration.sql"), "utf8"));
  const grants = ["quotas.view", "quotas.request", "quotas.approve", "printers.view",
    "printjobs.view_all", "system.settings.manage"];
  const feed = (role, permissions = grants, departmentId = 1) =>
    notifications(db, {role, permissions, id: 7, departmentId});
  const titles = async (...args) => (await feed(...args)).items.map(item => item.title);
  assert.deepEqual(await titles("admin"), ["Quota approvals", "Offline", "Directory sync failed"]);
  assert.deepEqual(await titles("manager"), ["Quota running low · Sales", "Request #1 approved"]);
  const adminItems = (await feed("admin")).items;
  assert.deepEqual(adminItems.map(item => item.target), ["quota-approvals", "printer", "directory-sync"]);
  assert.equal(adminItems[1].id, 1);
  const managerItems = (await feed("manager")).items;
  assert.deepEqual(managerItems.map(item => item.target), ["quota", "request"]);
  assert.equal(managerItems[1].id, 1);
  assert.deepEqual((await feed("executive")).items.map(item => item.target),
    ["printer-health", "print-alerts", "quota", "quota"]);
  const { quotaUsage } = require("../src/print-history");
  const usage = await db.query(`SELECT used FROM ${quotaUsage} q ORDER BY "departmentId", period DESC`);
  assert.deepEqual(usage.rows.map(row => row.used), [60, 100, 10]);
  assert.deepEqual(await titles("manager", grants, null), []);
  assert.deepEqual(await titles("executive"), ["Organization printer health", "Organization print alerts today",
    "Quota running low · Sales", "Quota updated · Finance"]);
  for (const role of ["admin", "executive", "manager"]) assert.deepEqual(await titles(role, []), []);
  assert.deepEqual(await feed("employee"), {enabled: false, items: []});
  await db.exec('UPDATE "SystemSetting" SET "notificationsEnabled" = false');
  assert.deepEqual(await feed("manager"), {enabled: false, items: []});
});

test("read state survives polls, isolates users and scopes, and preserves new alerts", async t => {
  const { syncHistory, markRead, cleanHistory } = require("../src/notification-history");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE TABLE "User"(id int PRIMARY KEY); INSERT INTO "User" VALUES (1),(2)');
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218080000_notification_history/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261223090000_remove_notification_last_seen/migration.sql"), "utf8"));
  const a = { id: 1, role: "manager", departmentId: 3, permissions: ["quotas.request"] };
  const b = { ...a, id: 2 };
  const alert = id => ({ key: String(id), target: "request", title: "Request", id });
  const poll = (user, ids) => syncHistory(db, user, ids.map(alert));
  const first = await poll(a, [1, 2]);
  const other = await poll(b, [1]);
  await markRead(db, a, [first[0].notificationId, other[0].notificationId]);
  assert.equal((await poll(b, [1]))[0].read, false);
  const next = await poll(a, [1, 2, 3]);
  assert.equal(next.filter(item => item.read).length, 1);
  await markRead(db, a, first.map(item => item.notificationId));
  assert.deepEqual((await poll(a, [1, 2, 3])).filter(item => !item.read).map(item => item.id), [3]);
  assert.equal((await poll({ ...a, departmentId: 4 }, [])).length, 0);
  assert.equal((await poll(a, [])).filter(item => !item.active).length, 3);
  const again = await poll(a, [1]);
  assert.equal(again.find(item => item.active).read, false);
  assert.equal((await poll({ ...a, permissions: [] }, [])).length, 0);
  await db.exec(`UPDATE "DashboardNotification" SET "createdAt"=now()-interval '31 days'`);
  await cleanHistory(db);
  assert.equal((await poll(a, [])).length, 0);
  assert.deepEqual((await db.query('SELECT id FROM "DashboardNotification"')).rows,
    [{ id: other[0].notificationId }]);
  const updated = await syncHistory(db, b, [{ ...alert(1), title: "Updated" }]);
  assert.equal(updated[0].notificationId, other[0].notificationId);
  assert.equal(updated[0].title, "Updated");
});
