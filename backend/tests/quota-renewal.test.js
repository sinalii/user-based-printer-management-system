const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { registerDashboard } = require("../src/dashboard");
const { renewQuotas } = require("../src/quota-renewal");

test("manual starts, monthly renewal, usage reset and cancellation", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Department"(id int PRIMARY KEY);
    INSERT INTO "Department" VALUES (1);
    CREATE TABLE "DepartmentQuota"("departmentId" int, period text, allocated int,
      used int DEFAULT 0, "allocationChangedAt" timestamptz, "startDate" date, "endDate" date,
      PRIMARY KEY ("departmentId", period));
  `);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261216120000_monthly_quota_renewal/migration.sql"), "utf8"));
  await db.exec('CREATE TABLE "QuotaCharge" ("departmentId" int, period text, pages int, state text)');
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217150000_derive_quota_usage/migration.sql"), "utf8"));
  await db.exec('CREATE TABLE "QuotaRequest"(id int, "departmentId" int, period text, "createdAt" timestamptz)');
  await db.exec(`ALTER TABLE "QuotaCharge" ADD COLUMN "queueId" text DEFAULT 'queue',
    ADD COLUMN "jobId" serial;`);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217160000_quota_period_type/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217170000_recurring_allowance/migration.sql"), "utf8"));
  await db.exec(`CREATE TABLE "PrintJob" ("queueId" text,"jobId" text,pages int,reason text);
    CREATE TABLE "SpoolerJob" ("agentId" text,"windowsJobId" bigint,"submittedAt" timestamptz);
    CREATE TABLE "WindowsAgent" (id text,"queueId" text,"computerName" text);
    ALTER TABLE "QuotaCharge" ALTER COLUMN "jobId" TYPE text;`);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218020000_quota_counters/migration.sql"), "utf8"));
  await db.exec(`
    ALTER TABLE "PrintJob" RENAME COLUMN "reservedQuotaIds" TO "quotaIds";
    ALTER TABLE "PrintJob" ADD "printedPages" int, ADD owner text, ADD "userId" int,
      ADD "departmentId" int, ADD "departmentFallback" text, ADD decision text,
      ADD status text, ADD "createdAt" timestamptz, ADD "submittedAt" timestamptz, ADD "sourceComputerName" text, ADD "documentName" text;
    CREATE TABLE "User"(id int, "displayName" text, "printUsername" text, "workEmail" text, "departmentId" int);
    CREATE TABLE "SiteDepartment"(id int, name text);
    INSERT INTO "SiteDepartment" VALUES (1,'Finance');
    CREATE TABLE "EmployeePrintRoster"(username text, email text, "departmentId" int);
    CREATE TABLE "PrinterQueue"(id text, "departmentId" int);
    INSERT INTO "PrinterQueue" VALUES ('q',1);
    INSERT INTO "PrintJob" ("queueId","jobId","submittedAt","printedPages") VALUES
      ('q','before','2027-12-15 18:29Z',9), ('q','start','2027-12-15 18:30Z',21),
      ('q','pending','2027-12-16 01:00Z',NULL), ('q','after','2027-12-31 18:30Z',3);
  `);
  let save;
  const noop = () => {};
  registerDashboard({ use: noop, get: noop, patch: noop, delete: noop, put: noop,
    post(path, handler) { if (path.endsWith("/quota")) save = handler; },
  }, { async connect() { return this; }, release() {}, async query(sql, args) {
    const { rows } = await db.query(sql, args);
    return { rows, rowCount: rows.length };
  } });
  const res = { locals: { dashboardUser: { permissions: ["quotas.manage"] } },
    status(code) { this.code = code; return this; }, json(value) { this.data = value; } };
  const body = { departmentId: 1, allocated: 100, periodType: "monthly", startDate: "2027-12-16" };
  await save({ method: "POST", body }, res);
  assert.equal(res.code, 201);
  assert.equal(res.data.used, 21);
  const { includeEarlierPrints } = require("../src/quota-accounting");
  assert.equal(await includeEarlierPrints(db, res.data.quotaId), undefined);
  assert.equal(res.data.periodType, "monthly");
  assert.equal(res.data.period, "2027-12");
  assert.equal(res.data.startDate, body.startDate);
  assert.equal(res.data.endDate, "2027-12-31");
  await db.exec('UPDATE "DepartmentQuota" SET allocated=120, used=70, reserved=10');
  await save({ method: "PUT", body: { ...body, period: "2027-12", allocated: 120 } }, res);
  assert.equal(res.data.used, 70);
  assert.equal(res.data.reserved, 10);
  await renewQuotas(db, "2028-02-01", 1);
  await renewQuotas(db, "2028-02-29");
  const { rows } = await db.query(`SELECT period, allocated, used, "startDate"::text, "endDate"::text
    FROM "DepartmentQuotaUsage" ORDER BY period`);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].used, 70);
  assert.deepEqual(rows[2], { period: "2028-02", allocated: 100, used: 0,
    startDate: "2028-02-01", endDate: "2028-02-29" });
  const edit = { ...body, period: "2028-02", autoRenew: false };
  await save({ method: "PUT", body: edit }, res);
  assert.equal(res.code, 400);
  await save({ method: "PUT", body: { ...edit, startDate: "2028-02-02" } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.data.startDate, "2028-02-02");
  await renewQuotas(db, "2028-03-01");
  assert.equal((await db.query('SELECT * FROM "DepartmentQuota"')).rows.length, 3);
  for (const [periodType, period, endDate] of [
    ["weekly", "2028-02-28-W", "2028-03-05"], ["daily", "2028-02-29", "2028-02-29"],
  ]) {
    const plan = { ...body, periodType, autoRenew: true, startDate: "2028-02-29" };
    await save({ method: "POST", body: plan }, res);
    assert.equal(res.code, 201);
    assert.equal(res.data.periodType, periodType);
    assert.equal(res.data.period, period);
    assert.equal(res.data.endDate, endDate);
    await save({ method: "POST", body: plan }, res);
    assert.equal(res.code, 409);
  }
  await db.exec(`UPDATE "DepartmentQuota" SET allocated=125 WHERE "periodType" IN ('daily','weekly')`);
  await renewQuotas(db, "2028-03-06");
  await renewQuotas(db, "2028-03-06");
  const renewed = await db.query(`SELECT "periodType", allocated, "endDate"::text AS last
    FROM "DepartmentQuota" WHERE "startDate"='2028-03-06' ORDER BY last`);
  assert.deepEqual(renewed.rows, [
    { periodType: "daily", allocated: 100, last: "2028-03-06" },
    { periodType: "weekly", allocated: 100, last: "2028-03-12" },
  ]);
  await save({ method: "PUT", body: { departmentId: 1, period: "2028-03-06", allocated: 100, autoRenew: false } }, res);
  assert.equal(res.code, 200);
  await renewQuotas(db, "2028-03-13");
  assert.deepEqual((await db.query(`SELECT "periodType" FROM "DepartmentQuota" WHERE "startDate">'2028-03-06'`)).rows,
    [{ periodType: "weekly" }]);
});
