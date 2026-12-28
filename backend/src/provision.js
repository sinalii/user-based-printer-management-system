const { roleIds } = require("./roles");
const { randomBytes, createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { Client } = require("pg");
const { passwordHash, validUsername, validPassword } = require("./dashboard-auth");
require("dotenv").config({ quiet: true });

async function provision() {
  const [kind, id, nameOrRole, department] = process.argv.slice(2);
  const valid = id?.trim() && (
    kind === "department" ||
    (kind === "queue" && nameOrRole?.trim()) ||
    (kind === "agent" && /^[a-zA-Z0-9_-]{1,64}$/.test(id) && nameOrRole?.trim() && department?.trim()) ||
    (kind === "admin" && validUsername(id) && nameOrRole === undefined)
  );
  if (!valid) {
    throw new Error('Use department "<name>", queue <id> "<printer name>", agent <id> <computer> <queue-id>, or admin <username>.');
  }

  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    if (kind === "admin") {
      if (process.stdin.isTTY) throw new Error("Pipe the Base64-encoded UTF-8 password into this command.");
      const encoded = readFileSync(0, "utf8").trim();
      const password = Buffer.from(encoded, "base64").toString("utf8");
      if (!validPassword(password)) throw new Error("Use a password of 8–64 characters.");
      const hash = await passwordHash(password);
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('pms.provision.admin'))");
      const existing = await client.query(
        `SELECT u.id, u."printUsername", u."passwordHash" FROM "User" u
         JOIN "Role" r ON r.id = u."roleId"
         WHERE r.id = ${roleIds.admin} AND u."workEmail" IS NULL FOR UPDATE OF u`,
      );
      if (existing.rowCount) {
        const [user] = existing.rows;
        if (user.printUsername !== id.trim() || user.passwordHash !== "disabled") {
          throw new Error("The system administrator already exists.");
        }
        await client.query('UPDATE "User" SET "passwordHash" = $2 WHERE id = $1', [user.id, hash]);
      } else {
        const result = await client.query(
          `INSERT INTO "User" ("printUsername", "passwordHash", "roleId")
           SELECT $1, $2, r.id FROM "Role" r WHERE r.id = ${roleIds.admin}
           ON CONFLICT DO NOTHING`,
          [id.trim(), hash],
        );
        if (!result.rowCount) throw new Error("This username is already in use.");
      }
      await client.query("COMMIT");
      console.log("System administrator account is configured.");
      return;
    }
    if (kind === "department") {
      await client.query('INSERT INTO "Department" (name) VALUES ($1) ON CONFLICT DO NOTHING', [id.trim()]);
      console.log("Department is configured.");
      return;
    }
    if (kind === "queue") {
      await client.query(
        'INSERT INTO "PrinterQueue" (id, name) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET name=$2',
        [id, nameOrRole],
      );
      console.log("Queue is configured.");
    } else if (kind === "agent") {
      const token = randomBytes(32).toString("hex");
      const hash = createHash("sha256").update(token).digest("hex");
      const result = await client.query(
        `INSERT INTO "WindowsAgent" (id, "computerName", "queueId", "tokenHash")
         SELECT $1, $2, id, $4 FROM "PrinterQueue" WHERE id = $3 AND "deletedAt" IS NULL
         ON CONFLICT (id) DO UPDATE SET "tokenHash" = EXCLUDED."tokenHash"
         WHERE lower("WindowsAgent"."computerName") = lower(EXCLUDED."computerName")
           AND "WindowsAgent"."queueId" = EXCLUDED."queueId"`,
        [id, nameOrRole, department, hash],
      );
      if (!result.rowCount) throw new Error("Register the queue first and use a new ID when changing a host or queue.");
      console.log(token);
    }
  } finally {
    await client.end();
  }
}

provision().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
