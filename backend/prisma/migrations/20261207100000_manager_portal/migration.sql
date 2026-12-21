ALTER TABLE "User" ADD COLUMN "inviteHash" TEXT;
CREATE UNIQUE INDEX "User_inviteHash_key" ON "User"("inviteHash");

CREATE TABLE "DashboardSession" (
  "tokenHash" TEXT PRIMARY KEY,
  "userId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX "DashboardSession_expiresAt_idx" ON "DashboardSession"("expiresAt");

CREATE TABLE "QuotaRequest" (
  id SERIAL PRIMARY KEY,
  "departmentId" INTEGER NOT NULL,
  period TEXT NOT NULL,
  "requesterId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  pages INTEGER NOT NULL CHECK (pages > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY ("departmentId", period) REFERENCES "DepartmentQuota"("departmentId", period) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "QuotaRequest_departmentId_createdAt_idx" ON "QuotaRequest"("departmentId", "createdAt");
