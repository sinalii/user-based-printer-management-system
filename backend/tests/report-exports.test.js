const test = require("node:test");
const assert = require("node:assert/strict");
const { sendReport } = require("../src/reports");

const result = {
  fields: [{ name: "employee" }, { name: "jobs" }],
  rows: [{ employee: "=1+1", jobs: "12" }],
};

function response() {
  return {
    attachment(name) { this.name = name; return this; },
    type() { return this; },
    send(body) { this.body = body; },
    sendStatus(code) { this.code = code; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
}

test("reports default to escaped CSV and reject unsupported formats", () => {
  const res = response();
  sendReport(res, "users", result);
  assert.equal(res.name, "users.csv");
  assert.match(res.body, /"'=1\+1"/);
  sendReport(res, "users", result, "html");
  assert.equal(res.code, 400);
});

test("PDF and Excel report downloads", { skip: !process.env.TEST_REPORT_EXPORTS }, async () => {
  for (const [format, magic] of [["pdf", "%PDF"], ["xlsx", "PK"]]) {
    const res = response();
    await sendReport(res, "users", result, format);
    assert.equal(res.name, "users." + format);
    assert.equal(res.body.subarray(0, magic.length).toString(), magic);
  }
});

test("budget quota reconciles regular pages, approvals, adjustments and missing plans", async t => {
  const { PGlite } = require("@electric-sql/pglite");
  const { budgetQuotaSql } = require("../src/budget-quota");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Department" (id int, name text);
    CREATE VIEW "SiteDepartment" AS SELECT * FROM "Department";
    INSERT INTO "Department" VALUES (1,'IT'), (2,'Sales'), (3,'Finance');
    CREATE TABLE "DepartmentQuotaUsage" (id int, "departmentId" int, "periodType" text, period text,
      "startDate" date, "endDate" date, allocated int, "recurringAllowance" int,
      "allocationChangedAt" timestamptz, used bigint, reserved bigint);
    INSERT INTO "DepartmentQuotaUsage" VALUES
      (1,1,'monthly','plan',current_date-2,current_date+2,600,500,now(),125,15),
      (2,1,'daily','another',current_date-1,current_date+1,50,null,now(),10,3),
      (3,2,'monthly','prior',current_date-40,current_date-10,40,60,now(),50,0);
    CREATE TABLE "QuotaRequest" (id int, "quotaId" int, status text, pages int, "decidedAt" timestamptz);
    INSERT INTO "QuotaRequest" VALUES (1,1,'approved',75,now()), (2,1,'approved',25,now()),
      (3,1,'pending',20,null), (4,1,'rejected',99,now()), (5,2,'approved',10,now());
  `);
  const result = await db.query(budgetQuotaSql);
  const { quotaUsage, withMonthlyAllowance } = require("../src/print-history");
  const limits = async () => (await db.query(
    `SELECT "normalPages" FROM ${withMonthlyAllowance(quotaUsage)} plans ORDER BY id`
  )).rows.map(q => q.normalPages);
  assert.deepEqual(await limits(), [500, null, 60]);
  await db.exec('UPDATE "DepartmentQuotaUsage" SET "recurringAllowance" = NULL WHERE id = 1');
  assert.deepEqual(await limits(), [500, null, 60]);
  const monthly = result.rows.find(r => r.period === "plan");
  assert.deepEqual([monthly.normal_pages, monthly.approved_extra_pages, monthly.total_pages,
    monthly.remaining_pages, monthly.pending_pages], [500, 100, 600, 460, 20]);
  assert.equal(monthly.approvals.length, 2);
  assert.equal(result.rows.find(r => r.period === "another").normal_pages, 40);
  assert.equal(result.rows.find(r => r.period === "prior").adjustment_pages, -20);
  assert.deepEqual(result.rows.filter(r => r.status === "No active plan").map(r => r.department), ["Finance", "Sales"]);
  const res = response();
  sendReport(res, "quotas", result);
  assert.equal(res.name, "budget-quota.csv");
  assert.match(res.body, /#1 \| 75 pages/);
  assert.doesNotMatch(res.body, /#4 \| 99 pages/);
  if (process.env.TEST_REPORT_EXPORTS) {
    for (const format of ["pdf", "xlsx"]) {
      const output = response();
      await sendReport(output, "quotas", result, format);
      assert.equal(output.name, "budget-quota." + format);
      assert.ok(output.body.length > 1000);
    }
  }
});
