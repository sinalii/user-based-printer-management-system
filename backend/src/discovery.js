const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");

const valid = (s, max) => typeof s === "string" && s.length <= max && !/[\x00-\x1f]/.test(s);
const local = q => q && valid(q.queue, 200) && q.queue.trim() && !/[\\/]/.test(q.queue) &&
  valid(q.driver, 255) && valid(q.port, 512) && !q.port.startsWith("\\\\") &&
  !/^(FILE:|PORTPROMPT:|NUL:|XPSPORT:|SHRFAX:)/i.test(q.port) &&
  !/Microsoft Print to PDF|Microsoft XPS|OneNote|^Fax$/i.test(q.driver + " " + q.queue);

async function transaction(pool, res, work) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const [status, body] = await work(db);
    await db.query(status === 200 ? "COMMIT" : "ROLLBACK");
    res.set("Cache-Control", "no-store").status(status).json(status === 200 ? body : { error: body });
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally { db.release(); }
}

function registerDiscovery(app, pool) {
  const attempts = new Map();
  app.post("/api/agents/:id/discover", async (req, res) => {
    const { computerName, printers, version } = req.body ?? {};
    const token = req.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const id = req.params.id;
    if (!token || !/^[a-f0-9]{32}$/.test(id) || !valid(computerName, 63) ||
        !/^[\w-]+$/.test(computerName) || !valid(version, 40) ||
        !Array.isArray(printers) || printers.length > 128 || !printers.every(local))
      return res.sendStatus(400);
    const hash = createHash("sha256").update(token).digest("hex");
    await transaction(pool, res, async db => {
      const updated = await db.query('UPDATE "PrintHost" SET seen=now(), ip=$4, version=$5 WHERE id=$1 AND credential=$2 AND host=$3',
        [id, hash, computerName, req.ip, version]);
      if (!updated.rowCount) {
        const now = Date.now();
        for (const [ip, limit] of attempts) if (limit.until <= now) attempts.delete(ip);
        const limit = attempts.get(req.ip) ?? { count: 0, until: now + 60000 };
        attempts.set(req.ip, limit);
        if (++limit.count > 10) return [429, "Try again in a minute."];
        const inserted = await db.query('INSERT INTO "PrintHost"(id,credential,host,ip,version) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [id, hash, computerName, req.ip, version]);
        if (!inserted.rowCount) return [401, "Installation credentials do not match."];
      }
      const list = printers.length ? printers : [{ queue: "", driver: "", port: "" }];
      await db.query(`UPDATE "QueueRequest" SET present=false WHERE installation=$1 AND present
        AND NOT (lower(queue) = ANY($2::text[]))`, [id, list.map(q => q.queue.toLowerCase())]);
      for (const { queue, driver, port } of list) {
        await db.query('INSERT INTO "QueueRequest"(id,installation,queue,driver,port) VALUES($1,$2,$3,$4,$5) ' +
          `ON CONFLICT (installation,lower(queue)) DO UPDATE SET present=true, driver=excluded.driver, port=excluded.port
           WHERE NOT "QueueRequest".present OR ("QueueRequest".driver,"QueueRequest".port) <> (excluded.driver,excluded.port)`,
          [randomUUID(), id, queue, driver, port]);
      }
      const { rows } = await db.query('SELECT binding AS "agentId", queue AS "printerName", a."queueId" FROM "QueueRequest" r ' +
        'JOIN "WindowsAgent" a ON a.id=r.binding WHERE installation=$1 AND present AND status=$2 AND a."tokenHash"=$3',
        [id, "approved", hash]);
      return [200, rows];
    });
  });
}

async function inventory(pool) {
  return (await pool.query('SELECT r.*, h.host,h.ip,h.version,h.installed,h.seen,a."queueId", ' +
    'EXISTS(SELECT FROM "WindowsAgent" w JOIN "PrinterQueue" p ON p.id=w."queueId" WHERE p."deletedAt" IS NULL AND lower(w."computerName")=lower(h.host) ' +
    'AND lower(p."windowsQueue")=lower(r.queue)) AS existing FROM "QueueRequest" r JOIN "PrintHost" h ON h.id=r.installation ' +
    'LEFT JOIN "WindowsAgent" a ON a.id=r.binding WHERE present OR status <> \'pending\' ORDER BY created DESC')).rows;
}

function registerReviews(router, pool, permission) {
  const guards = [permission("printers.manage"), permission("agents.manage"),
    (_, res, next) => res.locals.dashboardUser.role === "admin" ? next() : res.sendStatus(403)];
  router.get("/installer", ...guards, (_, res) => {
    const file = "PrintPilot-Agent-Setup.exe";
    res.download(path.resolve(__dirname, "../../agent/dist", file));
  });
  router.post("/printers/:id/disconnect", ...guards, changePrinter(false));
  router.delete("/printers/:id", ...guards, changePrinter(true));

  function changePrinter(remove) {
    return async (req, res) => transaction(pool, res, async db => {
      const id = req.params.id;
      const queue = await db.query('SELECT id FROM "PrinterQueue" WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE', [id]);
      if (!queue.rowCount) return [404, "Printer no longer registered."];
      const event = { action: remove ? "revoke" : "disable", user: res.locals.dashboardUser.id, at: new Date() };
      await db.query(`UPDATE "QueueRequest" r SET status=$2, history=history || $3::jsonb
        FROM "WindowsAgent" a WHERE r.binding=a.id AND a."queueId"=$1
          AND (r.status='approved' OR ($4 AND r.status='disabled'))`,
        [id, remove ? "revoked" : "disabled", JSON.stringify([event]), remove]);
      await db.query(`UPDATE "WindowsAgent" SET "tokenHash"='disabled', "queueHealthy"=false
        WHERE "queueId"=$1`, [id]);
      // Preserve historical job and agent references for reports and quotas.
      if (remove) await db.query('UPDATE "PrinterQueue" SET "deletedAt"=now() WHERE id=$1', [id]);
      return [200, { removed: remove }];
    });
  }

  router.post("/discoveries/:id", ...guards, async (req, res) => {
    const { action, name, siteId, departmentId, replace } = req.body ?? {};
    if (typeof action !== "string") return res.sendStatus(400);
    await transaction(pool, res, async db => {
      const { rows: [r] } = await db.query('SELECT r.*,h.host,h.credential FROM "QueueRequest" r JOIN "PrintHost" h ON h.id=r.installation WHERE r.id=$1 FOR UPDATE OF r', [req.params.id]);
      const allowed = { pending: ["approve","reject"], approved: ["disable","revoke"], disabled: ["enable","revoke"], rejected: ["restore"], revoked: ["restore"] };
      if (!r || !allowed[r.status]?.includes(action)) return [409, "Request changed. Refresh and review again."];
      let binding = r.binding;
      if (action === "approve" && r.queue) {
        if (!r.present || !valid(name,120) || !name.trim() || !Number.isInteger(siteId) || !Number.isInteger(departmentId))
          return [400, "Choose an available printer, name, site and department."];
        const dept = await db.query('SELECT id FROM "Department" WHERE id=$1 AND "siteId"=$2', [departmentId,siteId]);
        if (!dept.rowCount) return [400, "Invalid department for site."];
        await db.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)), hashtext(lower($2)))", [r.host,r.queue]);
        const { rows: [old] } = await db.query('SELECT a.id,q.id AS queue FROM "WindowsAgent" a JOIN "PrinterQueue" q ON q.id=a."queueId" WHERE q."deletedAt" IS NULL AND lower(a."computerName")=lower($1) AND lower(q."windowsQueue")=lower($2) FOR UPDATE', [r.host,r.queue]);
        if (old) {
          if (replace !== true) return [409, "Already registered. Verify the installation before replacing it."];
          const active = await db.query('SELECT id FROM "QueueRequest" WHERE binding=$1 AND status IN (\'approved\',\'disabled\')', [old.id]);
          if (active.rowCount) return [409, "Revoke the previous installation first."];
          binding = old.id;
          await db.query('UPDATE "PrinterQueue" SET name=$2,"departmentId"=$3 WHERE id=$1', [old.queue,name.trim(),departmentId]);
          await db.query('UPDATE "WindowsAgent" SET "tokenHash"=$2,"lastSeen"=NULL,"queueHealthy"=NULL WHERE id=$1',[binding,r.credential]);
        } else {
          binding = randomUUID();
          const queueId = randomUUID();
          await db.query('INSERT INTO "PrinterQueue"(id,name,"departmentId","windowsQueue") VALUES($1,$2,$3,$4)', [queueId,name.trim(),departmentId,r.queue]);
          await db.query('INSERT INTO "WindowsAgent"(id,"computerName","queueId","tokenHash") VALUES($1,$2,$3,$4)',[binding,r.host,queueId,r.credential]);
        }
      }
      if (binding && ["disable","revoke","enable"].includes(action))
        await db.query('UPDATE "WindowsAgent" SET "tokenHash"=$2,"queueHealthy"=false WHERE id=$1',[binding,action==="enable" ? r.credential : "disabled"]);
      const status = { approve:"approved", reject:"rejected", disable:"disabled", enable:"approved", revoke:"revoked", restore:"pending" }[action];
      await db.query('UPDATE "QueueRequest" SET status=$2,binding=$3,history=history || $4::jsonb WHERE id=$1',
        [r.id,status,binding,JSON.stringify([{ action, user:res.locals.dashboardUser.id, at:new Date() }])]);
      return [200,{ status }];
    });
  });
}

module.exports = { registerDiscovery, registerReviews, inventory };
