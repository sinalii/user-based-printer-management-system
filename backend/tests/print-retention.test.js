const test = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { deleteExpiredPrintJobs, expiresAt } = require("../src/print-retention");

test("retention uses calendar months, handles multiple batches and preserves recent decisions", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    SET TIME ZONE 'UTC';
    CREATE TABLE "PrintJob" ("queueId" text, "jobId" text, "createdAt" timestamptz,
      PRIMARY KEY ("queueId","jobId"));
    INSERT INTO "PrintJob" SELECT 'old', n::text, now()-interval '32 days' FROM generate_series(1,1001) n;
    INSERT INTO "PrintJob" VALUES ('new','1',now()-interval '27 days');
  `);
  const { rows } = await db.query(`
    SELECT ${expiresAt('submitted')} AS expiry FROM (VALUES
      ('2024-01-31 00:15+05:30'::timestamptz), ('2025-01-31 00:15+05:30'::timestamptz),
      ('2025-02-28 00:15+05:30'::timestamptz)) dates(submitted) ORDER BY submitted`);
  assert.deepEqual(rows.map(r => r.expiry.toISOString()), [
    "2024-02-28T18:45:00.000Z", "2025-02-27T18:45:00.000Z", "2025-03-27T18:45:00.000Z",
  ]);
  const client = { async query(sql, params) {
    return { rowCount: (await db.query(sql, params)).affectedRows };
  }};
  assert.equal(await deleteExpiredPrintJobs(client), 1001);
  assert.equal(await deleteExpiredPrintJobs(client), 0);
  assert.deepEqual((await db.query('SELECT "queueId" FROM "PrintJob"')).rows, [{queueId:"new"}]);
});
