const { roleIds } = require("./roles");
const { createHmac, randomInt, timingSafeEqual } = require("node:crypto");
const { configuredEmployeeMailer, validEmail } = require("./employee-mail");

const pendingPassword = "employee-otp-pending";
const eligibleRoster = `
  SELECT r.email, r.username, u.id
  FROM "EmployeePrintRoster" r LEFT JOIN "User" u ON u."workEmail" = r.email
  WHERE r.email = $1
    AND NOT EXISTS (SELECT 1 FROM "User" other WHERE lower(other."printUsername") = r.username
                    AND other."workEmail" IS DISTINCT FROM r.email)
    AND (u.id IS NULL OR (
      u."accountEnabled" AND u."printUsername" = r.username AND u."requestedDepartmentId" IS NULL
      AND u."isSignupPending" = false AND u."passwordHash" = 'employee-otp-pending'
      AND (u."roleId" IS NULL OR u."roleId" = ${roleIds.employee})
    ))`;

function registerEmployeeOnboarding(app, pool, { limitAttempts, passwordHash, validPassword }, {
  sendCode = configuredEmployeeMailer(), secret = process.env.EMPLOYEE_OTP_SECRET,
} = {}) {
  const ready = Boolean(sendCode && typeof secret === "string" && secret.length >= 32);
  const unavailable = { error: "Employee email verification is temporarily unavailable. Contact your PrintPilot administrator." };
  const invalid = { error: "The verification code is invalid, expired, or already used." };
  const digest = (email, code) => createHmac("sha256", secret).update(email).update(":").update(code).digest("hex");

  app.post("/api/auth/employee/code", limitAttempts, async (req, res) => {
    if (!ready) return res.status(503).json(unavailable);
    if (!validEmail(req.body?.email)) return res.status(400).json({ error: "Enter your work email address." });
    const email = req.body.email.trim().toLowerCase();
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    const codeHash = digest(email, code);
    const result = await pool.query(
      `INSERT INTO "EmployeeOnboardingCode" (email, "codeHash", "expiresAt")
       SELECT email, $2, now() + interval '10 minutes' FROM (${eligibleRoster}) eligible
       ON CONFLICT (email) DO UPDATE SET
         "codeHash" = EXCLUDED."codeHash", "expiresAt" = EXCLUDED."expiresAt", attempts = 0
       WHERE "EmployeeOnboardingCode"."expiresAt" <= now() + interval '9 minutes'`, [email, codeHash],
    );
    if (result.rowCount) {
      try {
        await sendCode(email, code);
      } catch {
        await pool.query('DELETE FROM "EmployeeOnboardingCode" WHERE email = $1 AND "codeHash" = $2', [email, codeHash]);
        return res.status(503).json(unavailable);
      }
    }
    res.sendStatus(202);
  });

  app.post("/api/auth/employee/password", limitAttempts, async (req, res) => {
    if (!ready) return res.status(503).json(unavailable);
    const { email: address, code, password } = req.body ?? {};
    if (!validEmail(address) || typeof code !== "string" || !/^\d{6}$/.test(code) || !validPassword(password)) {
      return res.status(400).json({ error: "Enter your work email, six-digit code, and a password of 8 to 64 characters." });
    }
    const email = address.trim().toLowerCase();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [challenge] } = await client.query(
        `UPDATE "EmployeeOnboardingCode" SET attempts = attempts + 1
         WHERE email = $1 AND "expiresAt" > now() AND attempts < 5 RETURNING "codeHash"`, [email],
      );
      if (!challenge || !timingSafeEqual(Buffer.from(challenge.codeHash, "hex"), Buffer.from(digest(email, code), "hex"))) {
        await client.query("COMMIT");
        return res.status(400).json(invalid);
      }

      await client.query('SELECT id FROM "User" WHERE "workEmail" = $1 FOR UPDATE', [email]);
      const { rows: [employee] } = await client.query(eligibleRoster, [email]);
      await client.query('DELETE FROM "EmployeeOnboardingCode" WHERE email = $1', [email]);
      if (!employee) {
        await client.query("COMMIT");
        return res.status(400).json(invalid);
      }

      const accountPassword = await passwordHash(password);
      const { rows: [account] } = employee.id
        ? await client.query(
          `UPDATE "User" SET "passwordHash" = $2, "mustChangePassword" = false,
             "roleId" = ${roleIds.employee}
           WHERE id = $1 AND "passwordHash" = $3 RETURNING id`, [employee.id, accountPassword, pendingPassword],
        )
        : await client.query(
          `INSERT INTO "User" ("workEmail", "printUsername", "passwordHash", "roleId")
           SELECT $1, $2, $3, id FROM "Role" WHERE id = ${roleIds.employee} ON CONFLICT DO NOTHING RETURNING id`, [email, employee.username, accountPassword],
        );
      if (!account) {
        await client.query("COMMIT");
        return res.status(400).json(invalid);
      }
      await client.query("COMMIT");
      res.sendStatus(204);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}

module.exports = { registerEmployeeOnboarding, pendingPassword };
