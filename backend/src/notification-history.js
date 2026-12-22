const { has } = require("./access-control");
const { notifications } = require("./notifications");

const scopeOf = user => user.role === "manager" ? "manager:" + user.departmentId : user.role;

// A historical entry must still meet the current role and permission checks.
function visibleTargets(user) {
  const may = code => has(user, code);
  const printers = may("printers.view") || may("printers.manage");
  const quotas = may("quotas.view") || may("quotas.manage");
  const allowed = {
    admin: {
      "quota-approvals": may("quotas.approve"), "manager-approvals": may("managers.review"),
      "printer-approvals": may("printers.manage") && may("agents.manage"), printer: printers, "directory-sync": may("system.settings.manage"),
    },
    executive: { "printer-health": printers, "print-alerts": may("printjobs.view_all"), quota: quotas },
    manager: user.departmentId ? { quota: quotas, request: may("quotas.request") } : {},
  }[user.role] || {};
  return Object.keys(allowed).filter(key => allowed[key]);
}

async function syncHistory(db, user, items) {
  const scope = scopeOf(user);
  const active = items.map(({ key, ...payload }) => ({ key, payload }));
  // Clearing the key keeps history while allowing a future recurrence to get a new ID.
  await db.query(`UPDATE "DashboardNotification" SET "activeKey" = NULL
    WHERE "userId" = $1 AND scope = $2 AND "activeKey" IS NOT NULL
      AND NOT ("activeKey" = ANY($3::text[]))`, [user.id, scope, active.map(item => item.key)]);
  if (active.length) {
    await db.query(`INSERT INTO "DashboardNotification" ("userId", scope, "activeKey", payload, "createdAt")
      SELECT $1, $2, key, payload, COALESCE((payload->>'time')::timestamptz, now())
      FROM jsonb_to_recordset($3::jsonb) AS alerts(key text, payload jsonb)
      WHERE NOT EXISTS (
        SELECT FROM "DashboardNotification" current_alert
        WHERE current_alert."userId" = $1 AND current_alert.scope = $2
          AND current_alert."activeKey" = alerts.key AND current_alert.payload = alerts.payload
          AND current_alert."lastSeen" >= now() - interval '1 day'
      )
      ON CONFLICT ("userId", scope, "activeKey") DO UPDATE
        SET payload = EXCLUDED.payload, "lastSeen" = now()`,
      [user.id, scope, JSON.stringify(active)]);
  }
  const { rows } = await db.query(`SELECT id, payload, "createdAt", "readAt", "activeKey" IS NOT NULL AS active
    FROM "DashboardNotification" WHERE "userId" = $1 AND scope = $2
      AND payload->>'target' = ANY($3::text[])
      AND ("activeKey" IS NOT NULL OR "createdAt" >= now() - interval '30 days')
    ORDER BY ("readAt" IS NULL) DESC, "createdAt" DESC, id DESC`, [user.id, scope, visibleTargets(user)]);
  return rows.map(row => ({
    ...row.payload, notificationId: row.id, time: row.createdAt, read: row.readAt != null, active: row.active,
  }));
}

async function notificationFeed(pool, user) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Serialize polls from multiple tabs for this account.
    await db.query("SELECT pg_advisory_xact_lock(7416, $1::int)", [user.id]);
    const feed = await notifications(db, user);
    if (feed.enabled) feed.items = await syncHistory(db, user, feed.items);
    await db.query("COMMIT");
    return feed;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function markRead(db, user, ids) {
  await db.query(`UPDATE "DashboardNotification" SET "readAt" = now()
    WHERE "userId" = $1 AND scope = $2 AND id = ANY($3::int[]) AND "readAt" IS NULL
      AND payload->>'target' = ANY($4::text[])`, [user.id, scopeOf(user), ids, visibleTargets(user)]);
}

async function cleanHistory(db) {
  await db.query(`DELETE FROM "DashboardNotification"
    WHERE ("activeKey" IS NULL AND "createdAt" < now() - interval '30 days')
       OR "lastSeen" < now() - interval '30 days'`);
}

module.exports = { notificationFeed, markRead, cleanHistory, syncHistory };
