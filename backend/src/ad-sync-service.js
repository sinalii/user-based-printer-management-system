const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: wait } = require("node:timers/promises");
const { Client } = require("pg");
const { syncDirectory } = require("./sync-directory");

const captureSnapshot = promisify(execFile);
const reader = path.join(__dirname, "../ad-sync/ReadDirectory.exe");
const ouMap = path.join(__dirname, "../department-ou-map.json");
const scheduleTimeZone = "Asia/Colombo";
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: scheduleTimeZone,
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dayMs = 24 * 60 * 60_000;
const retryDelayMs = 5 * 60_000;
const maxRetries = 2;
const settingsPollMs = 10_000;

async function readSnapshot() {
  let stdout;
  try {
    ({ stdout } = await captureSnapshot(reader, [ouMap], {
      encoding: "utf8",
      timeout: 20 * 60 * 1000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    }));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Build the AD reader with ad-sync/build.cmd.");
    throw new Error("AD snapshot failed. Check the service identity, LDAP connectivity, and OU map.");
  }
  const snapshot = JSON.parse(stdout);
  if (!Array.isArray(snapshot?.computers)) throw new Error("The AD snapshot must include computers.");
  return snapshot;
}

function describeError(error) {
  if (error instanceof SyntaxError) return "Invalid AD snapshot JSON.";
  if (error.code) return `Database operation failed (${error.code}).`;
  return error.message;
}

async function run() {
  const client = new Client({ connectionTimeoutMillis: 5000, connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    const { rows: [{ locked }] } = await client.query("SELECT pg_try_advisory_lock(1280345427, 1) AS locked");
    if (!locked) {
      console.log("Directory sync skipped because another copy is running.");
      return;
    }
    const queued = await client.query(
      `UPDATE "DirectorySyncRun" SET status = 'running', "startedAt" = now()
       WHERE id = (SELECT id FROM "DirectorySyncRun" WHERE status = 'queued' ORDER BY id LIMIT 1)
       RETURNING id`,
    );
    const { rows: [{ id }] } = queued.rowCount ? queued :
      await client.query('INSERT INTO "DirectorySyncRun" DEFAULT VALUES RETURNING id');
    try {
      const { employees, computers } = await readSnapshot();
      const { total, mapped, inserted, updated, deactivated } = await syncDirectory(employees, undefined, computers, id);
      console.log(`Synced ${total} AD identities: ${inserted} new, ${updated} updated, ${deactivated} deactivated, ${mapped} with new PC assignments.`);
      console.log(`Evaluated ${computers.length} AD computers for workstation assignments.`);
    } catch (error) {
      await client.query(
        `UPDATE "DirectorySyncRun" SET status = 'failed', "finishedAt" = now(), error = $2 WHERE id = $1`,
        [id, describeError(error)],
      );
      throw error;
    }
  } finally {
    await client.end();
  }
}

function nextDailyRun(now) {
  const [hour, minute, second] = clock.format(now).split(":").map(Number);
  const elapsedToday = ((hour * 60 + minute) * 60 + second) * 1000 + now % 1000;
  const untilTen = 10 * 60 * 60_000 - elapsedToday;
  return now + (untilTen > 0 ? untilTen : untilTen + dayMs);
}

async function runWithRetries(signal, nextScheduledRun) {
  for (let attempt = 0; attempt <= maxRetries && !signal.aborted; attempt++) {
    try {
      await run();
      return;
    } catch (error) {
      console.error(`Directory sync failed: ${describeError(error)}`);
      if (signal.aborted || attempt === maxRetries) return;
      if (Date.now() + retryDelayMs >= nextScheduledRun) return;
      console.log("Retrying directory sync in 5 minutes.");
      await wait(retryDelayMs, undefined, { signal });
    }
  }
}

async function readSchedule() {
  const client = new Client({ connectionTimeoutMillis: 5000, connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    const { rows: [settings] } = await client.query(
      `SELECT "directorySyncEnabled" AS enabled, "directorySyncIntervalMinutes" AS interval,
         (SELECT max("startedAt") FROM "DirectorySyncRun" WHERE status = 'succeeded') AS latest,
         EXISTS (SELECT 1 FROM "DirectorySyncRun" WHERE status = 'queued') AS queued
       FROM "SystemSetting" WHERE id = 1`,
    );
    return settings;
  } finally {
    await client.end();
  }
}

async function main(args = []) {
  if (args.length > 1 || (args.length && args[0] !== "--once")) {
    throw new Error("Usage: node src/ad-sync-service.js [--once]");
  }
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required for AD sync.");
  if (args[0] === "--once") return run();

  const startupSync = (process.env.AD_SYNC_ON_STARTUP ?? "false").trim().toLowerCase();
  if (startupSync !== "true" && startupSync !== "false") {
    throw new Error("AD_SYNC_ON_STARTUP must be true or false.");
  }

  const shutdown = new AbortController();
  if (require.main === module) {
    process.on("SIGINT", () => shutdown.abort());
    process.on("SIGTERM", () => shutdown.abort());
  }
  const { signal } = shutdown;
  console.log(`AD sync service started. Configured schedules use ${scheduleTimeZone}.`);
  try {
    let lastSchedule;
    let scheduledRun = Infinity;
    let startupPending = startupSync === "true";
    while (!signal.aborted) {
      const schedule = await readSchedule().catch((error) => {
        console.error(`Could not read the sync schedule: ${describeError(error)}`);
        return null;
      });
      if (schedule) {
        const now = Date.now();
        const key = schedule.enabled ? schedule.interval ?? "daily" : "disabled";
        const nextRun = () => !schedule.enabled ? Infinity
          : schedule.interval ? Date.now() + schedule.interval * 60_000 : nextDailyRun(Date.now());
        if (key !== lastSchedule) {
          scheduledRun = nextRun();
          if (key === "daily" && shouldCatchUp(now, schedule.latest)) scheduledRun = now;
        }
        lastSchedule = key;
        if (schedule.queued || (schedule.enabled && (startupPending || now >= scheduledRun))) {
          startupPending = false;
          scheduledRun = nextRun();
          await runWithRetries(signal, scheduledRun);
          if (schedule.interval) scheduledRun = nextRun();
        }
      }
      await wait(settingsPollMs, undefined, { signal });
    }
  } catch (error) {
    if (error.name !== "AbortError" || !signal.aborted) throw error;
  }
}

function shouldCatchUp(now, latest) {
  const today = nextDailyRun(now) - dayMs;
  return now - today < 14 * 60 * 60_000 && (!latest || latest < today);
}

module.exports = { main, nextDailyRun, shouldCatchUp };

if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(`Directory sync failed: ${describeError(error)}`);
  process.exitCode = 1;
});
