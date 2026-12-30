const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { applySnapshot } = require("../src/sync-directory");

test("directory sync preserves portal identities when roster emails change", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const alice = { objectGuid: "00000000-0000-0000-0000-000000000001", sAMAccountName: "Alice", mail: "Alice@example.test" };
  const bob = { objectGuid: "00000000-0000-0000-0000-000000000002", sAMAccountName: "Bob", mail: "bob@example.test" };
  const pcs = ["IT-ALICE-L","IT-ALICE-D","IT-BOB-D"].map(computerName => ({ computerName, department: "IT" }));
  await db.exec(`
    CREATE TABLE "Department"(id int,name text);
    CREATE UNIQUE INDEX "Department_normalized_name_key" ON "Department" (lower(btrim(name)));
    INSERT INTO "Department" VALUES (1,'IT');
    CREATE TABLE "EmployeePcAssignment"("computerName" text PRIMARY KEY, username text,
      email text, department text, "assignedEmployeeAdGuid" uuid);
    INSERT INTO "EmployeePcAssignment" VALUES ('IT-ALICE-L','alice','alice@example.test','IT','${alice.objectGuid}');
    CREATE VIEW "EmployeePrintRoster" AS SELECT username,email,department,1 AS "departmentId" FROM "EmployeePcAssignment";
    CREATE TABLE "EmployeeOnboardingCode"(email text PRIMARY KEY,"codeHash" text,"expiresAt" timestamptz,attempts int DEFAULT 0);
    CREATE TABLE "DashboardSession" ("userId" int);
    CREATE TABLE "Role"(id int PRIMARY KEY);
    INSERT INTO "Role" VALUES (3);
    CREATE TABLE "User"(id serial PRIMARY KEY,"printUsername" text,"workEmail" text,
      "accountEnabled" boolean,"requestedDepartmentId" int,"isSignupPending" boolean NOT NULL DEFAULT false,"passwordHash" text,"roleId" int);
  `);
  await db.exec(require("node:fs").readFileSync(require.resolve("../prisma/migrations/20261217180000_employee_directory/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261217190000_employee_email_key/migration.sql"), "utf8"));
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261218100000_department_sites/migration.sql"), "utf8"));
  await db.exec(`INSERT INTO "Department" (id,name,"siteId") VALUES (2,'IT',5)`);
  await assert.rejects(db.exec(`INSERT INTO "Department" (id,name,"siteId") VALUES (3,' it ',5)`), { code: "23505" });
  const assigned = async () => (await db.query(`SELECT d.name FROM "EmployeePrintRoster" r
    JOIN "SiteDepartment" d ON d.id=r."departmentId"`)).rows;
  assert.deepEqual(await assigned(), [{name:"Avissawella.IT"}]);
  await db.exec(`UPDATE "EmployeePcAssignment" SET department='ulapane.it'`);
  assert.deepEqual(await assigned(), [{name:"Ulapane.IT"}]);
  await db.exec(`UPDATE "EmployeePcAssignment" SET department='IT'`);
  await db.exec(`
    ALTER TABLE "User" ADD COLUMN "displayName" text;
    CREATE TABLE "PrintJob" ("queueId" text, "jobId" text, owner text, pages int, "printedPages" int, "userId" int,
      "sourceComputerName" text, "documentName" text, "departmentId" int, "departmentFallback" text,
      decision text, reason text, status text, "createdAt" timestamptz);
    INSERT INTO "PrintJob" ("departmentId", pages, decision) VALUES (1,3,'allow'),(1,4,'allow'),(2,9,'allow');
  `);
  const { printDecisions } = require("../src/print-history");
  assert.deepEqual((await db.query(`SELECT "departmentName", sum(pages)::int AS pages
    FROM ${printDecisions} jobs GROUP BY 1 ORDER BY 1`)).rows, [
    {departmentName:"Avissawella.IT", pages:7}, {departmentName:"Ulapane.IT", pages:9},
  ]);
  delete alice.objectGuid;
  delete bob.objectGuid;
  await db.exec(require("node:fs").readFileSync(require.resolve(
    "../prisma/migrations/20261228120000_employee_signup/migration.sql"), "utf8"));
  const additions = () => applySnapshot(db, [bob], [], undefined, true);
  assert.equal((await additions()).inserted, 1);
  assert.equal((await additions()).inserted, 0);
  assert.equal((await db.query('SELECT * FROM "Employee"')).rows.length, 2);
  assert.equal((await db.query('SELECT * FROM "EmployeePcAssignment"')).rows.length, 1);
  await applySnapshot(db,[alice,{...bob, site:"Ulapane"}],pcs);
  assert.deepEqual((await assigned()).map(row => row.name).sort(), ["Avissawella.IT","Ulapane.IT"]);
  assert.equal((await db.query('SELECT * FROM "Employee"')).rows.length,2);
  assert.equal((await db.query('SELECT * FROM "EmployeePcAssignment"')).rows.length,3);
  await db.exec(`INSERT INTO "User" ("printUsername","workEmail","accountEnabled","passwordHash","roleId")
    VALUES ('alice','alice@example.test',true,'test',3);
    INSERT INTO "DashboardSession" VALUES (1)`);
  const swapped = await applySnapshot(db,[{...alice,mail:bob.mail},{...bob,mail:alice.mail}],pcs);
  assert.equal(swapped.updated,2);
  assert.equal(swapped.inserted,0);
  assert.equal(swapped.deactivated,0);
  assert.deepEqual((await db.query('SELECT "workEmail" FROM "User"')).rows,[{workEmail:bob.mail}]);
  assert.equal((await db.query('SELECT * FROM "DashboardSession"')).rows.length,0);
  assert.equal((await db.query(`SELECT * FROM "EmployeePcAssignment" WHERE email='bob@example.test'`)).rows.length,2);
  await applySnapshot(db,[alice,{...bob,mail:alice.mail}],pcs);
  assert.equal((await db.query('SELECT email FROM "Employee" WHERE email IS NOT NULL')).rows.length,0);
  await applySnapshot(db,[{...bob,mail:null}],pcs);
  assert.deepEqual((await db.query('SELECT email FROM "Employee"')).rows,[]);
});


test("daily AD sync runs at 10 in Colombo and catches up after restart", () => {
  const { nextDailyRun, shouldCatchUp } = require("../src/ad-sync-service");
  const ten = Date.parse("2026-12-22T10:00:00+05:30");
  assert.equal(nextDailyRun(ten - 1), ten);
  assert.equal(nextDailyRun(ten), ten + 86400000);
  assert.equal(shouldCatchUp(ten - 1, null), false);
  assert.equal(shouldCatchUp(ten, null), true);
  assert.equal(shouldCatchUp(ten + 1000, new Date(ten)), false);
});
