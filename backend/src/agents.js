const { expiresAt } = require("./print-retention");
const { createHash } = require("node:crypto");
const { decideJob, validJobMetadata } = require("./print-jobs");

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/;
const validTime = (value) => typeof value === "string" &&
  timestamp.test(value) && Number.isFinite(Date.parse(value));
const validText = (value, limit) => typeof value === "string" && value.length <= limit && !value.includes("\0");

const { settleObservation, outcome } = require("./quota-accounting");

function registerAgents(app, pool) {
  require("./discovery").registerDiscovery(app, pool);
  app.use("/api/agents/:agentId", async (req, res, next) => {
    const token = req.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const computerName = req.body?.computerName;
    const queueId = req.body?.queueId;
    const configuration = req.method === "POST" && req.path === "/configuration";
    if (!token || !validText(computerName, 255) || (!configuration && !validText(queueId, 128)))
      return res.sendStatus(401);
    const hash = createHash("sha256").update(token).digest("hex");
    const result = await pool.query(
      `SELECT a.id, q.id AS "queueId", q."windowsQueue" AS "printerName",
              q."configVersion" AS version
       FROM "WindowsAgent" a JOIN "PrinterQueue" q ON q.id = a."queueId"
       WHERE a.id = $1 AND a."tokenHash" = $2 AND lower(a."computerName") = lower($3)
         AND ($4::text IS NULL OR a."queueId" = $4)`,
      [req.params.agentId, hash, computerName, configuration ? null : queueId],
    );
    if (!result.rowCount) return res.sendStatus(401);
    if (configuration) {
      const { queueId, printerName, version } = result.rows[0];
      // Installed agents use null to select their local queue and 500 ms default.
      const pollIntervalMs = printerName == null ? null : 500;
      return res.set("Cache-Control", "no-store").json({ queueId, printerName, pollIntervalMs, version });
    }
    res.locals.agentId = result.rows[0].id;
    next();
  });

  app.post("/api/agents/:agentId/heartbeat", async (req, res) => {
    const { queueHealthy, appliedConfigVersion = null } = req.body;
    if (typeof queueHealthy !== "boolean" || (appliedConfigVersion !== null &&
        (!Number.isInteger(appliedConfigVersion) || appliedConfigVersion < 1 || appliedConfigVersion > 2147483647)))
      return res.sendStatus(400);
    await pool.query(`UPDATE "WindowsAgent" SET "lastSeen" = now(), "queueHealthy" = $2,
      "appliedConfigVersion" = $3 WHERE id = $1`, [res.locals.agentId, queueHealthy, appliedConfigVersion]);
    return res.sendStatus(204);
  });

  app.post("/api/agents/:agentId/decision", async (req, res) => {
    const { queueId, jobId, owner, pages = null, sourceComputerName = null, documentName = null, unsupportedFormat = false } = req.body;
    if (typeof unsupportedFormat !== "boolean" || !validJobMetadata({ jobId, owner, pages, sourceComputerName, documentName }))
      return res.status(400).json({ error: "Invalid job metadata." });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const job = await decideJob(client, queueId, {
        jobId, owner: owner.trim(), pages, sourceComputerName: sourceComputerName?.trim() || null,
        documentName, reconsiderHold: true, unsupportedFormat,
      });
      await client.query("COMMIT");
      if (!job) return res.status(409).json({ error: "Job ID already used with different metadata." });
      return res.json({ decision: job.decision, reason: job.reason });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  app.post("/api/agents/:agentId/completion", async (req, res) => {
    const { computerName, queueId, job, pages, time, owner, printer } = req.body;
    if (!validTime(time) || !validText(owner, 256) || !owner.trim() ||
        !validText(printer, 200) || !printer.trim() ||
        !Number.isInteger(job) || job < 1 || job > 4294967295 ||
        !Number.isInteger(pages) || pages < 1 || pages > 2147483647)
      return res.sendStatus(400);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const matched = await require("./print-completions").applyCompletion(
        client, computerName, req.body, res.locals.agentId, queueId);
      await client.query("COMMIT");
      return res.sendStatus(matched ? 204 : 202);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  app.post("/api/agents/:agentId/events", async (req, res) => {
    const { eventId, windowsJobId, submittedAt, observedAt, owner, documentName, pages, status, present, sourceComputerName = null } = req.body;
    if (typeof eventId !== "string" || !uuid.test(eventId) ||
        !Number.isInteger(windowsJobId) || windowsJobId < 1 || windowsJobId > 4294967295 ||
        !validTime(submittedAt) || !validTime(observedAt) ||
        !validText(owner, 256) || !validText(documentName, 1024) || !validText(status, 256) ||
        (sourceComputerName !== null && !validText(sourceComputerName, 255)) ||
        typeof present !== "boolean" ||
        (pages !== null && (!Number.isInteger(pages) || pages < 1 || pages > 2147483647))) {
      return res.sendStatus(400);
    }

    const agentId = res.locals.agentId;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await recordObservation(client, agentId, req.body);
      await client.query("COMMIT");
      return res.sendStatus(204);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}

// The upsert locks the job until the surrounding transaction commits.
async function recordObservation(client, agentId, observation, now = new Date()) {
  const { windowsJobId, submittedAt, observedAt, owner, documentName, pages,
    status, present, sourceComputerName = null } = observation;
  // Lock before inserting, even if the authorization is still being calculated.
  const { rows: [key] } = await client.query(`
    SELECT "queueId", windows_print_key("computerName",$2,$3) AS id
    FROM "WindowsAgent" WHERE id=$1 AND ${expiresAt('$3::timestamptz')} > $4::timestamptz`,
    [agentId, windowsJobId, submittedAt, now]);
  if (!key) return;
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [key.queueId, key.id]);
  const { rowCount } = await client.query(
    `INSERT INTO "PrintJob" AS j ("agentId", "windowsJobId", "submittedAt", "observedAt",
        owner, "documentName", pages, status, present, "queueId", "jobId", "createdAt", "sourceComputerName")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$3,$12)
     ON CONFLICT ("queueId","jobId") DO UPDATE SET
       "agentId"=EXCLUDED."agentId", "windowsJobId"=EXCLUDED."windowsJobId",
       "submittedAt"=EXCLUDED."submittedAt", "observedAt"=EXCLUDED."observedAt",
       status=EXCLUDED.status, present=EXCLUDED.present,
       "sourceComputerName"=COALESCE(j."sourceComputerName",EXCLUDED."sourceComputerName"),
       owner=CASE WHEN j.decision IS NULL THEN EXCLUDED.owner ELSE j.owner END,
       "documentName"=CASE WHEN j.decision IS NOT NULL THEN j."documentName"
         WHEN lower(btrim(EXCLUDED."documentName")) IN ('', 'print document')
           THEN COALESCE(j."documentName", EXCLUDED."documentName")
         ELSE EXCLUDED."documentName" END,
       pages=CASE WHEN j.decision IS NULL THEN COALESCE(EXCLUDED.pages,j.pages) ELSE j.pages END
     WHERE j."observedAt" IS NULL OR (j."agentId"=EXCLUDED."agentId" AND j."observedAt"<EXCLUDED."observedAt")`,
    [agentId, windowsJobId, submittedAt, observedAt, owner, documentName, pages, status, present,
      key.queueId, key.id, sourceComputerName?.trim() || null],
  );
  // A delayed print confirmation can arrive after cleanup. Preserve the newer
  // snapshot and let settlement check the durable printedPages marker.
  if (rowCount || outcome(status) === "printed") {
    await settleObservation(client, agentId, windowsJobId, submittedAt, status, pages);
  }
}

module.exports = { registerAgents, recordObservation };
