const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const { settleObservation } = require("./quota-accounting");

// A Windows job number can be reused. Require a unique observation on this host,
// printer and account, submitted before the completion. Never guess between jobs.
async function applyCompletion(db, host, event, agentId = null, queueId = null) {
  const pages = Number(event.pages), number = Number(event.job);
  if (!Number.isInteger(pages) || pages < 1 || pages > 2147483647 ||
      !Number.isInteger(number) || number < 1 || !event.owner || !event.printer) return false;
  const { rows } = await db.query(`
    SELECT s."agentId", s."submittedAt"::text AS submitted
    FROM "WindowsAgent" a JOIN "PrinterQueue" q ON q.id=a."queueId"
    JOIN "PrintJob" s ON s."agentId"=a.id AND s."queueId"=q.id
    WHERE lower(a."computerName")=lower($1) AND lower(q."windowsQueue")=lower($2)
      AND s."windowsJobId"=$3 AND s."submittedAt" BETWEEN $4::timestamptz - interval '24 hours' AND $4
      AND lower(btrim(s.owner))=lower(btrim($5))
      AND ($6::text IS NULL OR a.id=$6) AND ($7::text IS NULL OR q.id=$7)
    LIMIT 2`, [host, event.printer, number, event.time, event.owner, agentId, queueId]);
  if (rows.length !== 1) return false;
  await settleObservation(db, rows[0].agentId, number, rows[0].submitted, "Printed", pages);
  const title = typeof event.documentName === "string" ? event.documentName.trim() : "";
  if (title && title.length <= 1024 && !title.includes("\0") && title.toLowerCase() !== "print document") {
    await db.query(`UPDATE "PrintJob" SET "documentName"=$4
      WHERE "agentId"=$1 AND "windowsJobId"=$2 AND "submittedAt"=$3
        AND "printedPages" IS NOT NULL
        AND lower(btrim(COALESCE("documentName", ''))) IN ('', 'print document')`,
    [rows[0].agentId, number, rows[0].submitted, title]);
  }
  return true;
}

async function readCompletions(seconds) {
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "read-print-completions.ps1"),
    String(seconds),
  ], { windowsHide: true, timeout: 20000, maxBuffer: 8388608 });
  return stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

function monitorCompletions(pool) {
  if (process.platform !== "win32") return;
  const host = process.env.COMPUTERNAME;
  const pending = new Map();
  let previous = Date.now() - 86400000;
  let failed = false;
  async function poll() {
    try {
      const now = Date.now();
      const result = await pool.query('SELECT 1 FROM "WindowsAgent" WHERE lower("computerName")=lower($1) LIMIT 1', [host]);
      if (!result.rowCount) return;
      for (const event of await readCompletions(Math.ceil((now - previous) / 1000) + 5)) {
        pending.set(event.record, event);
      }
      previous = now;
      for (const [id, event] of pending) {
        if (now - Date.parse(event.time) > 86400000) { pending.delete(id); continue; }
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const matched = await applyCompletion(client, host, event);
          await client.query("COMMIT");
          if (matched) pending.delete(id);
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      }
      failed = false;
    } catch (error) {
      if (!failed) console.warn("Local print completion check failed", error.code ?? error.name);
      failed = true;
    } finally {
      setTimeout(poll, 30000).unref();
    }
  }
  poll();
}

module.exports = { monitorCompletions, applyCompletion, readCompletions };
