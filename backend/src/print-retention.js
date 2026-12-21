const batchSize = 1000;
const hour = 60 * 60 * 1000;

// Add a calendar month to the job's local time so January 31 expires on
// February 28 (29 in leap years). Subtracting a month from today differs.
const expiresAt = column =>
  `((${column} AT TIME ZONE 'Asia/Colombo') + interval '1 month') AT TIME ZONE 'Asia/Colombo'`;

async function deleteExpiredPrintJobs(db) {
  let deleted = 0;
  for (;;) {
    // The first bound uses the createdAt index. Each batch commits independently.
    const result = await db.query(`
      WITH expired AS (
        SELECT "queueId", "jobId" FROM "PrintJob"
        WHERE "createdAt" <= now() - interval '672 hours'
          AND ${expiresAt('"createdAt"')} <= now()
        ORDER BY "createdAt" LIMIT $1 FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "PrintJob" j USING expired e
      WHERE j."queueId" = e."queueId" AND j."jobId" = e."jobId"`, [batchSize]);
    deleted += result.rowCount;
    if (result.rowCount < batchSize) return deleted;
  }
}

function startPrintRetention(pool) {
  async function run() {
    try {
      const count = await deleteExpiredPrintJobs(pool);
      if (count) console.log(`Removed ${count} expired print jobs.`);
    } catch (error) {
      console.error("Print history cleanup failed", error.code ?? error.name);
    }
    try {
      await require("./notification-history").cleanHistory(pool);
    } catch (error) {
      console.error("Notification cleanup failed", error.code ?? error.name);
    } finally {
      setTimeout(run, hour).unref();
    }
  }
  run();
}

module.exports = { deleteExpiredPrintJobs, startPrintRetention, expiresAt };
