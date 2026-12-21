const { createHash, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { accountAccess } = require("./access-control");
const { registerEmployeeOnboarding } = require("./employee-onboarding");

const deriveKey = promisify(scrypt);
const sessionAge = 8 * 60 * 60 * 1000;
const cookieName = "print_dashboard";
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const validUsername = (username) => typeof username === "string" && !!username.trim() && username.length <= 128;
const validPassword = (password) => typeof password === "string" && password.length >= 8 && password.length <= 64;

function sessionToken(req) {
  const token = req.get("cookie")?.match(/(?:^|;\s*)print_dashboard=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token ? hashToken(token) : null;
}

function cookieOptions(req) {
  return {
    httpOnly: true, sameSite: "strict", path: "/api",
    secure: req.secure || process.env.DASHBOARD_SECURE_COOKIE === "true",
  };
}

async function passwordHash(password, salt = randomBytes(16).toString("hex")) {
  return `scrypt:${salt}:${(await deriveKey(password, salt, 64)).toString("hex")}`;
}

async function matchesPassword(password, hash) {
  const stored = hash?.match(/^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/);
  const salt = stored?.[1] ?? "00000000000000000000000000000000";
  const key = await deriveKey(password, salt, 64);
  return timingSafeEqual(key, Buffer.from(stored?.[2] ?? "0".repeat(128), "hex")) && Boolean(stored);
}

async function startSession(req, res, pool, user) {
  const token = randomBytes(32).toString("hex");
  await pool.query('DELETE FROM "DashboardSession" WHERE "expiresAt" <= now() OR "tokenHash" = $1',
    [sessionToken(req)]);
  const result = await pool.query(
    `INSERT INTO "DashboardSession" ("tokenHash", "userId", "expiresAt")
     SELECT $1, id, $3 FROM "User" WHERE id = $2 AND "accountEnabled" AND "passwordHash" = $4 FOR SHARE`,
    [hashToken(token), user.id, new Date(Date.now() + sessionAge), user.passwordHash],
  );
  if (!result.rowCount) return res.status(401).json({ error: "Your credentials changed. Sign in again." });
  res.cookie(cookieName, token, { ...cookieOptions(req), maxAge: sessionAge });
  if (user.mustChangePassword) return res.json({ mustChangePassword: true });
  res.sendStatus(204);
}

function createAttemptLimiter() {
  const attempts = new Map();
  let windowEnds = 0;
  return function limitAttempts(req, res, next) {
    if (Date.now() >= windowEnds) {
      attempts.clear();
      windowEnds = Date.now() + 60_000;
    }
    const count = attempts.get(req.ip) ?? 0;
    if (count >= 12 || (!count && attempts.size >= 4096)) {
      return res.status(429).json({ error: "Too many attempts. Try again in a minute." });
    }
    attempts.set(req.ip, count + 1);
    next();
  };
}

function registerDashboardAuth(app, pool, employeeOptions) {
  const limitAttempts = createAttemptLimiter();
  app.use("/api/auth", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST" && !req.is("application/json")) return res.sendStatus(415);
    next();
  });
  registerEmployeeOnboarding(app, pool, { limitAttempts, passwordHash, validPassword }, employeeOptions);

  app.post("/api/auth/signup", limitAttempts, async (req, res) => {
    const { email, password, role, departmentId = null } = req.body ?? {};
    if (!validUsername(email) || !/^[^@\s]+@[^@\s]+$/.test(email.trim()) || !validPassword(password) ||
        role !== "manager" || !Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647) {
      return res.status(400).json({ error: "Enter your work email, department, and a password of 8 to 64 characters for a manager account." });
    }
    await pool.query(
      `INSERT INTO "User" ("workEmail", "printUsername", "passwordHash", "isSignupPending",
                          "requestedDepartmentId", "accessRequestedAt")
       SELECT e.email, e.username, $2, true, $3, now()
       FROM "EmployeePrintRoster" e WHERE e.email = $1
         AND EXISTS (SELECT 1 FROM "Department" WHERE id = $3)
         AND NOT EXISTS (SELECT 1 FROM "User" u WHERE lower(u."printUsername") = e.username
           AND (u."workEmail" IS DISTINCT FROM e.email OR u."passwordHash" <> 'rejected-signup'))
       ON CONFLICT ("workEmail") DO UPDATE SET
         "passwordHash" = EXCLUDED."passwordHash", "isSignupPending" = EXCLUDED."isSignupPending",
         "requestedDepartmentId" = EXCLUDED."requestedDepartmentId", "accessRequestedAt" = now(), "accountEnabled" = true
       WHERE "User"."passwordHash" = 'rejected-signup' AND "User"."printUsername" = EXCLUDED."printUsername"
         AND "User"."roleId" IS NULL`,
      [email.trim().toLowerCase(), await passwordHash(password), departmentId],
    ).catch((error) => {
      if (error.constraint !== "User_printUsername_key") throw error;
    });
    res.sendStatus(202);
  });

  app.get("/api/auth/signup/departments", async (_req, res) => {
    const { rows } = await pool.query('SELECT id, name FROM "SiteDepartment" ORDER BY name, id');
    res.json(rows);
  });

  app.post("/api/auth/login", limitAttempts, async (req, res) => {
    const { username, password } = req.body ?? {};
    if (!validUsername(username) || typeof password !== "string" || !password || password.length > 128) {
      return res.status(400).json({ error: "Enter your work email or portal username and password." });
    }
    const { rows: [user] } = await pool.query(
      `${accountAccess}
       WHERE u."printUsername" = $1 OR u."workEmail" = lower($1)
       ORDER BY (u."workEmail" = lower($1)) DESC NULLS LAST, u.id LIMIT 1`, [username.trim()],
    );
    if (!await matchesPassword(password, user?.passwordHash)) {
      return res.status(401).json({ error: "Username or password is incorrect." });
    }
    if (!user.accountEnabled || (user.workEmail && !user.rosterActive)) {
      return res.status(403).json({ error: "Your account is inactive or has no matching work PC assignment." });
    }
    if (user.isSignupPending) {
      return res.status(403).json({
        error: "Your account request is awaiting administrator approval. Share request reference " + user.id + " with your administrator.",
      });
    }
    if (!user.role) {
      return res.status(403).json({ error: "Your account is awaiting administrator approval." });
    }
    await startSession(req, res, pool, user);
  });

  app.post("/api/auth/change-password", limitAttempts, async (req, res) => {
    const token = sessionToken(req);
    const { currentPassword, password } = req.body ?? {};
    if (!token) return res.sendStatus(401);
    if (!validPassword(password) || typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 128 || password === currentPassword) {
      return res.status(400).json({ error: "Choose a new password of 8 to 64 characters different from your current password." });
    }
    const { rows: [user] } = await pool.query(
      `SELECT u.id, u."passwordHash" FROM "User" u JOIN "DashboardSession" s ON s."userId" = u.id
       WHERE s."tokenHash" = $1 AND s."expiresAt" > now() AND u."accountEnabled" AND u."passwordHash" LIKE 'scrypt:%'`, [token],
    );
    if (!user || !await matchesPassword(currentPassword, user.passwordHash)) {
      return res.status(403).json({ error: "The current password or sign-in session is invalid." });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE "User" u SET "passwordHash" = $4, "mustChangePassword" = false
         WHERE u.id = $1 AND u."passwordHash" = $2 AND u."accountEnabled"
           AND EXISTS (SELECT 1 FROM "DashboardSession" s
             WHERE s."userId" = u.id AND s."tokenHash" = $3 AND s."expiresAt" > now())`,
        [user.id, user.passwordHash, token, await passwordHash(password)],
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return res.sendStatus(409);
      }
      await client.query('DELETE FROM "DashboardSession" WHERE "userId" = $1', [user.id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.clearCookie(cookieName, cookieOptions(req));
    res.sendStatus(204);
  });

  app.post("/api/auth/logout", async (req, res) => {
    const token = sessionToken(req);
    if (token) await pool.query('DELETE FROM "DashboardSession" WHERE "tokenHash" = $1', [token]);
    res.clearCookie(cookieName, cookieOptions(req));
    res.sendStatus(204);
  });
}

module.exports = { registerDashboardAuth, createAttemptLimiter, sessionToken, passwordHash, validUsername, validPassword };
