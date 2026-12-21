BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "DashboardNotification" (
  id SERIAL PRIMARY KEY,
  "userId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  scope TEXT NOT NULL,
  "activeKey" TEXT,
  payload JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastSeen" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "readAt" TIMESTAMPTZ,
  UNIQUE ("userId", scope, "activeKey")
);
CREATE INDEX "DashboardNotification_lastSeen_idx" ON "DashboardNotification" ("lastSeen");
COMMIT;
