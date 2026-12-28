const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { reserve, settleObservation, outcome } = require("../src/quota-accounting");
const { applyCompletion } = require("../src/print-completions");
const { printDecisions, quotaUsage, adminQuotaUsage } = require("../src/print-history");

test("only confirmed pages settle once across overlapping plans", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "DepartmentQuota" ("departmentId" int, period text, "startDate" date, "endDate" date,
      allocated int, used int DEFAULT 0, "monthlyAllowance" int, "allocationChangedAt" timestamptz,
      PRIMARY KEY ("departmentId",period));
    INSERT INTO "DepartmentQuota" VALUES (1,'2026-12','2026-12-01','2026-12-31',50),
      (1,'2026-12-16','2026-12-16','2026-12-16',10);
    CREATE TABLE "PrinterQueue"(id text PRIMARY KEY, "windowsQueue" text,"departmentId" int);
    INSERT INTO "PrinterQueue" VALUES ('q','Office',1);
    CREATE TABLE "WindowsAgent"(id text,"queueId" text,"computerName" text);
    INSERT INTO "WindowsAgent" VALUES ('a','q','PC');
    CREATE TABLE "PrintJob"("queueId" text,"jobId" text,owner text,pages int,
      "userId" int,"sourceComputerName" text,"documentName" text,"assignmentRequired" boolean,
      "departmentId" int,"departmentFallback" text,decision text,reason text,"createdAt" timestamptz);
    CREATE TABLE "SpoolerJob"("agentId" text,"windowsJobId" bigint,"submittedAt" timestamptz,
      pages int, owner text, "sourceComputerName" text, "documentName" text);
    INSERT INTO "SpoolerJob" VALUES ('a',1,'2026-12-15 18:31Z',3,'alex');
    CREATE TABLE "Department"(id int, name text);
    CREATE VIEW "SiteDepartment" AS SELECT * FROM "Department";
    INSERT INTO "Department" VALUES (1,'IT');
    CREATE TABLE "User"(id int, "displayName" text,"printUsername" text,"workEmail" text,"departmentId" int);
    CREATE TABLE "EmployeePrintRoster"(username text,email text,"departmentId" int);
  `);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217140000_confirmed_quota/migration.sql"), "utf8"));
  await db.exec(`
    INSERT INTO "User" (id, "displayName") VALUES (7,'Alice');
    INSERT INTO "PrintJob" ("queueId","jobId",owner,"userId","departmentId","departmentFallback",decision,reason)
      VALUES ('q','linked','alice',7,1,NULL,'hold','test'), ('q','unmatched','guest',NULL,NULL,'Unmapped team','hold','test');
  `);
  const client = { async query(sql, args) {
    const result = await db.query(sql, args);
    return { rows: result.rows, rowCount: result.affectedRows || result.rows.length };
  }};
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217150000_derive_quota_usage/migration.sql"), "utf8"));
  await db.exec('CREATE TABLE "QuotaRequest"(id int, "departmentId" int, period text, "createdAt" timestamptz)');
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217160000_quota_period_type/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217170000_recurring_allowance/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218020000_quota_counters/migration.sql"), "utf8"));
  const check = async (used, reserved) => {
    const { rows } = await db.query(`SELECT used,reserved FROM ${quotaUsage} q`);
    assert.deepEqual(rows, [{ used, reserved }, { used, reserved }]);
  };
  await db.exec(`ALTER TABLE "SpoolerJob" ADD COLUMN "observedAt" timestamptz DEFAULT '2000-01-01',
    ADD COLUMN status text DEFAULT 'Printing', ADD COLUMN present boolean DEFAULT true,
    ADD PRIMARY KEY ("agentId","windowsJobId","submittedAt")`);
  await db.exec(`ALTER TABLE "WindowsAgent" ADD PRIMARY KEY (id);
    ALTER TABLE "PrintJob" ADD PRIMARY KEY ("queueId","jobId");`);
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218040000_unify_print_jobs/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218050000_simplify_job_identity/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218060000_restore_job_source/migration.sql"), "utf8"));
  const labels = await db.query(`SELECT "employeeName", "departmentName" FROM ${printDecisions} j ORDER BY "jobId"`);
  assert.deepEqual(labels.rows, [
    {employeeName: "Alice", departmentName: "IT"},
    {employeeName: "guest", departmentName: "Unmapped team"},
  ]);
  const { recordObservation } = require("../src/agents");
  const observe = (windowsJobId, status, pages, second, documentName = "test") => recordObservation(client, "a", {
    windowsJobId, submittedAt: time, observedAt: "2026-12-15T18:32:0" + second + "Z",
    owner: "alex", sourceComputerName: "PC1", documentName, pages, status, present: true,
  }, new Date("2026-12-16"));
  const time = "2026-12-15T18:31:00Z";
  const key = n => "PC-" + n + "-" + (621355968000000000n + BigInt(Date.parse(time)) * 10000n);
  const authorize = async (n,pages) => {
    const result = await reserve(client,1,"2026-12-16",pages);
    if (result.allowed) {
      await db.query(`INSERT INTO "PrintJob" ("queueId","jobId",pages,"quotaIds","departmentId","createdAt",owner,decision,reason)
        VALUES ('q',$1,$2,$3,1,$4,'alex','allow','within_quota')`,[key(n),pages,result.ids,time]);
    }
    return result;
  };
  for (const status of ["Printing, Retained","Spooling","Complete","Deleting"]) {
    assert.equal(outcome(status), null);
  }
  assert.equal((await authorize(2,8)).allowed, true);
  assert.equal((await authorize(3,3)).allowed, false);
  await check(0,8);
  await observe(2,"Printing",8,2);
  await observe(2,"Cancelled",null,1);
  await check(0,8);
  await observe(2,"Cancelled",null,3);
  await observe(2,"Cancelled",null,3);
  await check(0,0);
  assert.equal((await authorize(3,5)).allowed, true);
  await observe(3,"Deleted",5,4);
  await check(0,0);
  await observe(3,"Printed, Retained",4,3);
  await observe(3,"Printed, Retained",4,3);
  assert.deepEqual((await db.query(`SELECT status,"sourceComputerName","printedPages" FROM "PrintJob"
    WHERE "windowsJobId"=3`)).rows, [{status:"Deleted", sourceComputerName:"PC1", printedPages:4}]);
  await settleObservation(client,"a",3,time,"Printed",4);
  await settleObservation(client,"a",3,time,"Deleted",4);
  await check(4,0);
  // Keep the fixture inside the rolling history window regardless of test date.
  const usageAtSubmission = adminQuotaUsage.replaceAll("now()", "TIMESTAMPTZ '2026-12-16 01:00Z'");
  const adminTotals = async () => (await db.query(
    `SELECT used, "observedPages" FROM ${usageAtSubmission} q`)).rows;
  assert.deepEqual(await adminTotals(), Array(2).fill({ used: 4, observedPages: 3 }));
  const event = { job: 1, printer: "Office", owner: "alex", pages: 3, time: "2026-12-15T18:32:00Z" };
  assert.equal(await applyCompletion(client,"PC",{ ...event, owner: "other" }), false);
  assert.equal(await applyCompletion(client,"PC",event,"other","q"), false);
  assert.equal(await applyCompletion(client,"PC",event,"a","other"), false);
  assert.equal(await applyCompletion(client,"PC",event,"a","q"), true);
  assert.equal(await applyCompletion(client,"PC",event), true);
  assert.equal(await applyCompletion(client,"PC",event), true);
  await check(7,0);
  assert.deepEqual(await adminTotals(), Array(2).fill({ used: 7, observedPages: 0 }));
  assert.equal((await authorize(4,4)).allowed, false);
  assert.equal((await authorize(4,2)).allowed, true);
  await check(7,2);
  await db.exec('DELETE FROM "PrintJob"');
  await check(7,0);
  await settleObservation(client,"a",3,time,"Printed",4);
  await check(7,0);
  await recordObservation(client,"a",{windowsJobId:3,submittedAt:time,status:"Printed",pages:4},
    new Date("2027-02-01"));
  const expired = await require("../src/print-jobs").decideJob(client, "q",
    { jobId: key(3), owner: "alex", pages: 4 }, new Date("2027-02-01"));
  assert.equal(expired.reason, "job_expired");
  assert.equal((await db.query('SELECT * FROM "PrintJob"')).rows.length,0);

  // Five pages remain on the daily plan. Use the agent's real decision and history paths.
  await db.exec(`
    UPDATE "DepartmentQuota" SET used=5;
    ALTER TABLE "EmployeePrintRoster" ADD COLUMN department text;
    INSERT INTO "EmployeePrintRoster" VALUES ('alex','alex@example.org',1,'IT');
    CREATE TABLE "Employee"(username text,email text);
    INSERT INTO "Employee" VALUES ('alex','alex@example.org');
    CREATE TABLE "EmployeePcAssignment"("computerName" text,email text,department text);
    INSERT INTO "EmployeePcAssignment" VALUES ('PC1','alex@example.org','IT');
    CREATE VIEW "DepartmentLookup" AS SELECT * FROM "Department";
    CREATE TABLE "PrintPolicy"(id int,enabled boolean,"maxPages" int,decision text);
  `);
  const decide = (n, pages, unsupportedFormat = false) => require("../src/print-jobs").decideJob(client, "q", {
    jobId: key(n), owner: "alex", sourceComputerName: "PC1", documentName: "test",
    pages, unsupportedFormat, reconsiderHold: true,
  }, new Date("2026-12-16"));
  await observe(5, "Paused", 10, 1);
  assert.equal((await decide(5, 10)).decision, "block");
  assert.equal((await decide(5, 10)).reason, "quota_exceeded");
  await observe(5, "Deleted", 10, 2);
  await observe(5, "Printed", 10, 3);
  assert.deepEqual((await db.query(`SELECT decision,reason,pages,"printedPages" FROM ${printDecisions} j
    WHERE "jobId"=$1`, [key(5)])).rows, [
    { decision: "block", reason: "quota_exceeded", pages: 10, printedPages: null },
  ]);
  assert.equal((await decide(6, 10, true)).decision, "block");
  assert.equal((await decide(7, 4, true)).decision, "hold");
  assert.equal((await decide(8, null)).decision, "hold");
  await db.exec(`INSERT INTO "PrintPolicy" VALUES (1,true,3,'hold')`);
  assert.equal((await decide(9, 10)).decision, "block");
  assert.equal((await decide(10, 4)).decision, "hold");
  await db.exec('DELETE FROM "PrintPolicy"');
  await check(5,0);
  assert.equal((await decide(11, 5)).decision, "allow");
  assert.equal((await decide(12, 1)).decision, "block");
  await check(5,5);
  await observe(98, "Printing", 2, 1, "Print Document");
  const completed = { ...event, job:98, pages:2, documentName:"Minutes.docx" };
  assert.equal(await applyCompletion(client,"PC",completed,"other","q"), false);
  const title = async () => (await db.query('SELECT "documentName" FROM "PrintJob" WHERE "windowsJobId"=98')).rows[0].documentName;
  assert.equal(await title(), "Print Document");
  await db.exec('UPDATE "PrinterQueue" SET "departmentId"=NULL; UPDATE "PrintJob" SET owner=\'guest98\' WHERE "windowsJobId"=98');
  assert.equal(await applyCompletion(client,"PC",{ ...completed, owner:"guest98" },"a","q"), true);
  assert.equal(await title(), "Minutes.docx");
  await observe(98, "Deleted", 2, 2, "Print Document");
  assert.equal(await title(), "Minutes.docx");
  await observe(99, "Printing", 9, 1);
  await db.exec('UPDATE "PrintJob" SET owner=\'guest99\' WHERE "windowsJobId"=99; UPDATE "PrinterQueue" SET "departmentId"=NULL');
  assert.equal(await applyCompletion(client,"PC",{ ...event, job:99, owner:"guest99", pages:2 },"a","q"), true);
  assert.equal((await db.query('SELECT "printedPages" FROM "PrintJob" WHERE "windowsJobId"=99')).rows[0].printedPages, 2);
  await check(5,5);
});

test("approved retries require a current assignment and never reserve again", async () => {
  const { decideJob } = require("../src/print-jobs");
  const request = { jobId:"retry", owner:"alex", documentName:"sample", pages:2 };
  const job = { ...request, sourceComputerName:"PC1", decision:"allow", departmentId:1, userId:7 };
  const client = { async query(sql, args) {
    if (sql.includes("pg_advisory_xact_lock")) return {};
    if (sql.includes('FROM "PrintJob"')) return { rows:[job] };
    if (sql.includes('FROM "EmployeePrintRoster"')) return {
      rows:[{ username:"alex", pcMatches:args[1]==="pc1", departmentId:1, userId:7 }],
    };
    assert.fail("Unexpected query during retry");
  }};
  const retry = sourceComputerName => decideJob(client,"q",{ ...request, sourceComputerName });
  assert.equal(await retry(null),null);
  assert.equal(await retry("PC2"),null);
  assert.equal(await retry("PC1"),job);
});
